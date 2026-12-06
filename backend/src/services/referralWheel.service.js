/**
 * Referral wheel + invite accounting + leaderboard + contest settlement.
 *
 * Invariants (all enforced server-side, inside transactions that lock the user row):
 *  - an invite is one ReferralInvite row; refereeId is UNIQUE, so it can never be counted twice
 *  - an invite counts only when status = QUALIFIED (verified e-mail + admin conditions)
 *  - available = qualified - sum(invitesConsumed of the user's spins); history (qualified) never decreases
 *  - a spin is idempotent by `requestId` (UNIQUE) and pays exactly once, atomically with the spin row
 */
const prisma = require('../config/db');
const { AppError } = require('../utils/errors');
const { adjustPoints } = require('./points.service');
const E = require('./wheelEngine');

const CONFIG_KEY = 'referral_wheel_config';
const REQUEST_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;

/* ------------------------------------------------------------------ config */

let cache = { at: 0, cfg: null };

async function getConfig({ fresh = false } = {}) {
  if (!fresh && cache.cfg && Date.now() - cache.at < 5000) return cache.cfg;
  const row = await prisma.appSetting.findUnique({ where: { key: CONFIG_KEY } });
  const cfg = E.normalizeReferralConfig(row?.valueJson || {}, {});
  cache = { at: Date.now(), cfg };
  return cfg;
}

async function saveConfig(input) {
  const prev = await getConfig({ fresh: true });
  let cfg;
  try { cfg = E.normalizeReferralConfig(input, prev); } catch (e) { throw new AppError(e.message, 400, 'CONFIG_INVALID'); }
  const valueJson = JSON.parse(JSON.stringify(cfg));
  await prisma.appSetting.upsert({ where: { key: CONFIG_KEY }, create: { key: CONFIG_KEY, valueJson }, update: { valueJson } });
  cache = { at: Date.now(), cfg };
  return { before: prev, after: cfg };
}

function _resetCacheForTests() { cache = { at: 0, cfg: null }; }

/* ------------------------------------------------------------------ invites */

/**
 * Registers the invite at signup (status PENDING, or REJECTED when it is an obvious abuse pattern).
 * Never throws for abuse - the signup itself still succeeds, the invite just does not count.
 */
async function registerInvite(client, { referrer, referee, refereeDeviceId, refereeIp, cfg }) {
  if (!referrer || referrer.id === referee.id) return null;
  let status = 'PENDING';
  let rejectReason = null;
  if (referrer.deletedAt || referrer.status === 'BANNED') { status = 'REJECTED'; rejectReason = 'REFERRER_UNAVAILABLE'; }
  else if (cfg.eligibility.blockSameDevice && refereeDeviceId && referrer.deviceId && referrer.deviceId === refereeDeviceId) { status = 'REJECTED'; rejectReason = 'SAME_DEVICE'; }
  else if (cfg.eligibility.blockSameIp && refereeIp && referrer.lastIp && referrer.lastIp === refereeIp) { status = 'REJECTED'; rejectReason = 'SAME_IP'; }
  const existing = await client.referralInvite.findUnique({ where: { refereeId: referee.id } });
  if (existing) return existing; // the same invite is never created twice
  return client.referralInvite.create({ data: { referrerId: referrer.id, refereeId: referee.id, status, rejectReason } });
}

/** Evaluates the admin conditions for one PENDING invite and atomically promotes it to QUALIFIED. */
async function qualifyInvite(client, invite, cfg, now = new Date()) {
  if (!invite || invite.status !== 'PENDING') return false;
  const referee = await client.user.findUnique({ where: { id: invite.refereeId } });
  if (!referee || referee.deletedAt || !referee.emailVerified || referee.status === 'BANNED') return false;
  if (invite.referrerId === invite.refereeId) return false;
  const need = cfg.eligibility;
  if (need.minAccountAgeHours > 0) {
    const since = referee.emailVerifiedAt || referee.createdAt;
    if (now.getTime() - new Date(since).getTime() < need.minAccountAgeHours * 3600000) return false;
  }
  if (need.minCompletedTasks > 0) {
    const done = await client.task.count({ where: { executorId: referee.id, status: 'VERIFIED' } });
    if (done < need.minCompletedTasks) return false;
  }
  const upd = await client.referralInvite.updateMany({
    where: { id: invite.id, status: 'PENDING' },
    data: { status: 'QUALIFIED', qualifiedAt: now },
  });
  if (upd.count === 1) {
    // v1.6 milestone rewards (5 / 10 / 50 ... set by the admin), paid once per user and milestone
    try {
      // eslint-disable-next-line global-require
      await require('./referralAdmin.service').onInviteQualified(client, invite.referrerId);
    } catch (e) { console.warn('[referral] milestone check failed:', e.message); }
  }
  return upd.count === 1;
}

/** Called after e-mail verification (same transaction client) and by the periodic sweep. */
async function qualifyInviteForReferee(client, refereeId, cfg) {
  const invite = await client.referralInvite.findUnique({ where: { refereeId } });
  return qualifyInvite(client, invite, cfg);
}

async function sweepPending(limit = 200) {
  const cfg = await getConfig();
  const pending = await prisma.referralInvite.findMany({ where: { status: 'PENDING' }, orderBy: { createdAt: 'asc' }, take: limit });
  let promoted = 0;
  for (const inv of pending) {
    try { if (await qualifyInvite(prisma, inv, cfg)) promoted += 1; } catch (e) { console.warn('[referral] sweep error:', e.message); }
  }
  return promoted;
}

/* ------------------------------------------------------------------ user state */

async function lockUser(tx, userId) {
  await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${userId} FOR UPDATE`;
}

async function userCounts(client, userId) {
  const [total, qualified, pending, consumedAgg, spinsCount, u] = await Promise.all([
    client.referralInvite.count({ where: { referrerId: userId } }),
    client.referralInvite.count({ where: { referrerId: userId, status: 'QUALIFIED' } }),
    client.referralInvite.count({ where: { referrerId: userId, status: 'PENDING' } }),
    client.referralSpin.aggregate({ where: { userId }, _sum: { invitesConsumed: true } }),
    client.referralSpin.count({ where: { userId } }),
    client.user.findUnique({ where: { id: userId }, select: { referralAdjustTotal: true, referralAdjustReward: true } }),
  ]);
  // v1.6: admin adjustments (never fake users). Display counts include all of them; the wheel (a reward) only
  // counts the adjustments the admin allowed to count for rewards.
  const adjustTotal = Number((u && u.referralAdjustTotal) || 0);
  const adjustReward = Number((u && u.referralAdjustReward) || 0);
  return {
    invitedTotal: Math.max(0, total + adjustTotal), qualified: Math.max(0, qualified + adjustReward), realQualified: qualified,
    pending, consumed: Number(consumedAgg._sum.invitesConsumed || 0), spinsCount, adjustTotal, adjustReward,
    displayQualified: Math.max(0, qualified + adjustTotal),
  };
}

function publicPrize(p, chancePct) {
  return { id: p.id, label: p.label, points: String(p.points), type: p.type || 'POINTS', giftText: p.giftText || null, color: p.color, chancePct };
}

async function activePrizes(client = prisma) {
  return client.referralWheelPrize.findMany({ where: { isActive: true }, orderBy: { sortOrder: 'asc' } });
}

/**
 * The per-round limit only makes sense for scheduled rounds (daily, weekly, ...). For the ALWAYS schedule
 * the whole event is one endless "round", so applying it would allow a single spin per user for ever.
 */
function roundLimited(cfg, roundKey) {
  return cfg.maxSpinsPerUserPerRound > 0 && !!roundKey && roundKey !== 'always';
}

function scheduleView(cfg, nowMs) {
  const s = E.scheduleState(cfg, nowMs);
  const iso = (v) => (v == null ? null : new Date(v).toISOString());
  const secs = (v) => (v == null ? null : Math.max(0, Math.ceil((v - nowMs) / 1000)));
  return {
    state: s.state, isOpen: s.isOpen,
    opensAt: iso(s.opensAt), closesAt: iso(s.closesAt), nextOpenAt: iso(s.nextOpenAt),
    secondsToNextOpen: secs(s.nextOpenAt), secondsToClose: s.isOpen ? secs(s.closesAt) : null,
    serverNow: new Date(nowMs).toISOString(), label: E.scheduleLabel(cfg.schedule), roundKey: s.roundKey,
  };
}

async function buildMe(client, userId, cfg, sched) {
  const c = await userCounts(client, userId);
  const acc = E.inviteAccounting({ qualified: c.qualified, consumed: c.consumed, required: cfg.requiredInvites });
  const spins = await client.referralSpin.findMany({ where: { userId }, orderBy: { createdAt: 'desc' }, take: 20 });
  let roundSpins = 0;
  const limited = roundLimited(cfg, sched.roundKey);
  if (limited) roundSpins = await client.referralSpin.count({ where: { userId, roundKey: sched.roundKey } });
  const roundOk = !(limited && roundSpins >= cfg.maxSpinsPerUserPerRound);
  return {
    totalInvites: acc.totalInvites, invitedTotal: c.invitedTotal, qualifiedInvites: acc.totalInvites, pendingInvites: c.pending,
    consumedInvites: acc.consumedInvites, availableInvites: acc.availableInvites, requiredInvites: acc.requiredInvites,
    spinsCount: c.spinsCount, canSpin: acc.canSpin && roundOk, progressPct: acc.progressPct,
    displayInvites: c.displayQualified, adminAdjusted: c.adjustTotal, adminAdjustedForRewards: c.adjustReward,
    wins: spins.map((s) => ({ prizeLabel: s.prizeLabel, points: String(s.points), at: s.createdAt.toISOString() })),
  };
}

/* ------------------------------------------------------------------ leaderboard */

async function rankedInviters(cfg, { period = true, take }) {
  const where = { status: 'QUALIFIED' };
  if (period) {
    const q = {};
    if (cfg.leaderboard.periodStart) q.gte = new Date(cfg.leaderboard.periodStart);
    if (cfg.leaderboard.periodEnd) q.lt = new Date(cfg.leaderboard.periodEnd);
    if (Object.keys(q).length) where.qualifiedAt = q;
  }
  const groups = await prisma.referralInvite.groupBy({
    by: ['referrerId'], where, _count: { _all: true }, _min: { qualifiedAt: true },
    orderBy: { _count: { referrerId: 'desc' } }, take: Math.max(take * 3, 30),
  });
  // v1.6: admin adjustments allowed to count for rewards (made inside the period) are part of the competition.
  const adjWhere = { countsForRewards: true };
  if (where.qualifiedAt) adjWhere.createdAt = where.qualifiedAt;
  const adjGroups = await prisma.referralAdjustment.groupBy({ by: ['userId'], where: adjWhere, _sum: { delta: true }, _min: { createdAt: true } });
  const adjBy = new Map(adjGroups.map((a) => [a.userId, a]));
  const ids = [...new Set([...groups.map((g) => g.referrerId), ...adjGroups.map((a) => a.userId)])];
  const users = await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, email: true, status: true, deletedAt: true } });
  const byId = new Map(users.map((u) => [u.id, u]));
  const inviteBy = new Map(groups.map((g) => [g.referrerId, g]));
  const rows = ids
    .map((id) => ({ id, g: inviteBy.get(id), a: adjBy.get(id), u: byId.get(id) }))
    .filter(({ u }) => u && !u.deletedAt && u.status !== 'BANNED')
    .map(({ g, a, u }) => {
      const invites = (g ? g._count._all : 0) + Number((a && a._sum && a._sum.delta) || 0);
      const firstAt = [g && g._min.qualifiedAt, a && a._min && a._min.createdAt].filter(Boolean).map((d) => new Date(d).getTime());
      return { userId: u.id, name: u.name, email: u.email, invites, since: firstAt.length ? Math.min(...firstAt) : 0 };
    })
    .filter((r) => r.invites > 0)
    .sort((a, b) => b.invites - a.invites || a.since - b.since || (a.userId < b.userId ? -1 : 1));
  return rows.slice(0, take).map((r, i) => ({ ...r, rank: i + 1 }));
}

/**
 * Other users see a short public name, never the full registration name: "Walid Benali" -> "Walid B.".
 * Single words are kept (cut at 20 characters); an empty name becomes "User".
 */
function publicName(name) {
  const parts = String(name == null ? '' : name).replace(/[\u0000-\u001f\u007f<>]/g, ' ').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return 'User';
  const first = Array.from(parts[0]).slice(0, 20).join('');
  if (parts.length === 1) return first;
  const initial = Array.from(parts[parts.length - 1])[0];
  return initial ? `${first} ${initial}.` : first;
}

async function leaderboardView(cfg, viewerId, { hasSpun }) {
  const lb = cfg.leaderboard;
  const visible = lb.enabled && (lb.visibility === 'ALL' || hasSpun);
  const base = {
    visible, size: lb.size, periodStart: lb.periodStart, periodEnd: lb.periodEnd, winnersCount: lb.winnersCount,
    rankPrizes: cfg.rankPrizes.slice().sort((a, b) => a.rank - b.rank), entries: [], myRank: null, myInvites: 0,
  };
  if (!visible) return base;
  const rows = await rankedInviters(cfg, { take: Math.max(lb.size, 100) });
  base.entries = rows.slice(0, lb.size).map((r) => ({ rank: r.rank, name: publicName(r.name), invites: r.invites, isMe: r.userId === viewerId }));   // no internal ids, no full names
  const me = rows.find((r) => r.userId === viewerId);
  if (me) { base.myRank = me.rank; base.myInvites = me.invites; }
  return base;
}

/* ------------------------------------------------------------------ status + spin */

async function status(userId, now = Date.now()) {
  const cfg = await getConfig();
  const sched = scheduleView(cfg, now);
  const [prizes, me] = await Promise.all([activePrizes(), buildMe(prisma, userId, cfg, sched)]);
  const pct = E.chancePcts(prizes);
  return {
    success: true, enabled: cfg.enabled,
    config: { requiredInvites: cfg.requiredInvites, title: cfg.title, description: cfg.description },
    schedule: sched, me,
    prizes: prizes.map((p, i) => publicPrize(p, pct[i])),
    leaderboard: await leaderboardView(cfg, userId, { hasSpun: me.spinsCount > 0 }),
  };
}

async function spin(userId, requestId, now = Date.now()) {
  if (!REQUEST_ID_RE.test(String(requestId || ''))) throw new AppError('requestId مطلوب (8-64 حرفاً).', 400, 'REQUEST_ID_REQUIRED');
  const cfg = await getConfig();

  const replay = async (rec) => {
    if (rec.userId !== userId) throw new AppError('requestId مستخدم من حساب آخر.', 409, 'REQUEST_ID_CONFLICT');
    const prize = await prisma.referralWheelPrize.findUnique({ where: { id: rec.prizeId } });
    const user = await prisma.user.findUnique({ where: { id: userId } });
    const sched = scheduleView(cfg, now);
    return { success: true, replayed: true, prize: publicPrize(prize, null), points: String(rec.points), balance: String(user.points), me: await buildMe(prisma, userId, cfg, sched) };
  };

  const prior = await prisma.referralSpin.findUnique({ where: { requestId } });
  if (prior) return replay(prior);

  const s = E.scheduleState(cfg, now);
  if (s.state === 'DISABLED') throw new AppError('عجلة الإحالة متوقفة حالياً.', 403, 'REFERRAL_WHEEL_DISABLED');
  if (!s.isOpen) {
    throw new AppError(s.state === 'ENDED' ? 'انتهت فعالية عجلة الإحالة.' : 'عجلة الإحالة مغلقة الآن.', 403, 'REFERRAL_WHEEL_CLOSED')
      .withData({ state: s.state, nextOpenAt: s.nextOpenAt ? new Date(s.nextOpenAt).toISOString() : null });
  }
  const prizes = await activePrizes();
  const chosen = E.pickWeighted(prizes);
  if (!chosen) throw new AppError('لا توجد جوائز مفعّلة لعجلة الإحالة.', 503, 'NO_PRIZES');
  const credit = chosen.type === 'POINTS' ? BigInt(chosen.points) : 0n;

  let out;
  try {
    out = await prisma.$transaction(async (tx) => {
      await lockUser(tx, userId);
      const dup = await tx.referralSpin.findUnique({ where: { requestId } });
      if (dup) return { dup };
      const c = await userCounts(tx, userId);
      const acc = E.inviteAccounting({ qualified: c.qualified, consumed: c.consumed, required: cfg.requiredInvites });
      if (!acc.canSpin) {
        throw new AppError(`تحتاج ${acc.requiredInvites} دعوة مؤهلة للمشاركة. المتاح لديك: ${acc.availableInvites}.`, 403, 'NOT_ENOUGH_INVITES')
          .withData({ available: acc.availableInvites, required: acc.requiredInvites });
      }
      if (roundLimited(cfg, s.roundKey)) {
        const inRound = await tx.referralSpin.count({ where: { userId, roundKey: s.roundKey } });
        if (inRound >= cfg.maxSpinsPerUserPerRound) throw new AppError('استخدمت مشاركتك في هذه الجولة.', 429, 'ROUND_SPIN_LIMIT');
      }
      const rec = await tx.referralSpin.create({
        data: { userId, prizeId: chosen.id, prizeLabel: chosen.label, points: credit, invitesConsumed: acc.requiredInvites, roundKey: s.roundKey, requestId },
      });
      let user;
      if (credit > 0n) user = await adjustPoints(userId, credit, 'SPIN_REWARD', { refType: 'ReferralSpin', refId: rec.id, note: `Referral wheel: ${chosen.label}` }, tx);
      else user = await tx.user.findUnique({ where: { id: userId } });
      return { rec, user };
    }, { timeout: 15000, maxWait: 10000 });
  } catch (e) {
    if (e && e.code === 'P2002') { // lost a race on the unique requestId -> behave as replay
      const again = await prisma.referralSpin.findUnique({ where: { requestId } });
      if (again) return replay(again);
    }
    throw e;
  }
  if (out.dup) return replay(out.dup);
  const sched = scheduleView(cfg, now);
  return { success: true, replayed: false, prize: publicPrize(chosen, null), points: String(out.rec.points), balance: String(out.user.points), me: await buildMe(prisma, userId, cfg, sched) };
}

/* ------------------------------------------------------------------ scheduler jobs */

/** Creates the round row once (unique roundKey) and notifies all users exactly once when a round opens. */
async function announceOpenRound(now = Date.now(), notifyAll = null) {
  const cfg = await getConfig();
  const s = E.scheduleState(cfg, now);
  if (!s.isOpen || !s.roundKey || s.roundKey === 'always') return false;
  let created = false;
  try {
    await prisma.referralWheelRound.create({ data: { roundKey: s.roundKey, startsAt: new Date(s.opensAt), endsAt: s.closesAt ? new Date(s.closesAt) : null } });
    created = true;
  } catch (e) { if (!(e && e.code === 'P2002')) throw e; }
  if (created && notifyAll) {
    try { await notifyAll('🎡 عجلة الإحالة مفتوحة الآن', 'ادخل الآن واستخدم مشاركتك قبل إغلاق الجولة!'); } catch (e) { console.warn('[referral] announce failed:', e.message); }
    await prisma.referralWheelRound.updateMany({ where: { roundKey: s.roundKey }, data: { notifiedAt: new Date() } });
  }
  return created;
}

function contestKeyOf(cfg) {
  return `${cfg.leaderboard.periodStart || 'start'}__${cfg.leaderboard.periodEnd}`;
}

/** When the contest period is over, pays the configured rank prizes once (unique contestKey+rank / contestKey+user). */
async function settleContest(now = Date.now(), notifyUser = null) {
  const cfg = await getConfig();
  const lb = cfg.leaderboard;
  if (!lb.enabled || !lb.periodEnd || lb.winnersCount < 1 || Date.parse(lb.periodEnd) > now) return { settled: 0 };
  const prizes = new Map(cfg.rankPrizes.map((r) => [r.rank, r]));
  const contestKey = contestKeyOf(cfg);
  const rows = (await rankedInviters(cfg, { take: lb.winnersCount })).filter((r) => r.invites > 0);
  let settled = 0;
  for (const row of rows) {
    const prize = prizes.get(row.rank);
    const points = prize ? BigInt(prize.points) : 0n;
    try {
      await prisma.$transaction(async (tx) => {
        await tx.referralContestAward.create({ data: { contestKey, rank: row.rank, userId: row.userId, points, invites: row.invites, label: prize?.label || null } });
        if (points > 0n) await adjustPoints(row.userId, points, 'REFERRAL_BONUS', { refType: 'ReferralContest', refId: contestKey, note: `Referral contest rank #${row.rank}` }, tx);
      }, { timeout: 15000 });
      settled += 1;
      if (notifyUser) { try { await notifyUser(row.userId, `🏆 المركز ${row.rank} في مسابقة الدعوات`, points > 0n ? `حصلت على ${points} نقطة. مبروك!` : 'مبروك على فوزك!'); } catch (_) { /* best effort */ } }
    } catch (e) {
      if (!(e && e.code === 'P2002')) console.warn('[referral] award failed:', e.message); // P2002 = already awarded (idempotent)
    }
  }
  return { settled, contestKey };
}

module.exports = {
  CONFIG_KEY, getConfig, saveConfig, registerInvite, qualifyInvite, qualifyInviteForReferee, sweepPending,
  status, spin, leaderboardView, rankedInviters, announceOpenRound, settleContest, contestKeyOf, scheduleView, publicName,
  userCounts, activePrizes, publicPrize, lockUser, _resetCacheForTests,
};
