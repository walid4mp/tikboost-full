/**
 * Referral wheel + invite accounting + leaderboard + contest settlement.
 *
 * Invariants (all enforced server-side, inside transactions that lock the user row):
 *  - an invite is one ReferralInvite row; refereeId is UNIQUE, so it can never be counted twice
 *  - an invite counts only when status = QUALIFIED (verified e-mail + admin conditions)
 *  - v1.7: qualified referrals are converted into PARTICIPATIONS by the admin's levels (e.g. 3 => 1, or 10 => 3 and
 *    20 => 5), each level once per cycle (unique key); a spin uses one participation; history never decreases
 *  - a spin is idempotent by `requestId` (UNIQUE) and delivers exactly once, atomically with the spin row
 */
const crypto = require('crypto');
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

/**
 * Evaluates the admin conditions for one PENDING invite and atomically promotes it to QUALIFIED.
 *
 * v1.8 anti-abuse: the referee must have claimed an install id at e-mail verification (one account per install —
 * a batch of signups made on one phone gives a single device, so only one of them can ever qualify) and that install
 * must not be the referrer's own. A referral that fails these hard rules is REJECTED (it can never be paid).
 *
 * v1.8: the per-referral bonus (rewards.referralBonusPoints) is paid HERE, once, when the friend really meets the
 * conditions — not at sign-up. Idempotency key `ref-bonus:<refereeId>` (+ the v1.6 ledger check for bonuses paid
 * before v1.8) makes a second payment impossible. `notes` (optional array) receives the notification to send after
 * the transaction commits.
 */
async function qualifyInvite(client, invite, cfg, now = new Date(), notes = null) {
  if (!invite || invite.status !== 'PENDING') return false;
  const referee = await client.user.findUnique({ where: { id: invite.refereeId } });
  if (!referee || referee.deletedAt || !referee.emailVerified || referee.status === 'BANNED') return false;
  if (invite.referrerId === invite.refereeId) return false;
  const referrer = await client.user.findUnique({ where: { id: invite.referrerId }, select: { id: true, deviceId: true, deletedAt: true, status: true } });
  const reject = async (reason) => {
    await client.referralInvite.updateMany({ where: { id: invite.id, status: 'PENDING' }, data: { status: 'REJECTED', rejectReason: reason } });
    return false;
  };
  if (!referrer || referrer.deletedAt || referrer.status === 'BANNED') return reject('REFERRER_UNAVAILABLE');
  if (!referee.deviceId) return reject('NO_OWN_DEVICE'); // the install was already used by another account
  if (cfg.eligibility.blockSameDevice && referrer.deviceId && referrer.deviceId === referee.deviceId) return reject('SAME_DEVICE');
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
    await payReferralBonus(client, invite, referee, notes);
    // v1.6 milestone rewards (5 / 10 / 50 ... set by the admin), paid once per user and milestone
    try {
      // eslint-disable-next-line global-require
      await require('./referralAdmin.service').onInviteQualified(client, invite.referrerId);
    } catch (e) { console.warn('[referral] milestone check failed:', e.message); }
  }
  return upd.count === 1;
}

/** The per-qualified-referral bonus of the referrer (once per referee). */
async function payReferralBonus(client, invite, referee, notes) {
  // eslint-disable-next-line global-require
  const { getSettings } = require('./appSettings.service');
  const settings = await getSettings();
  const bonus = settings.referralProgram?.perQualifiedEnabled === false ? 0n : BigInt(settings.rewards.referralBonusPoints || 0);
  // bonuses paid at verification by versions before v1.8 have no idempotency key: never pay those twice
  const legacy = await client.pointLog.findFirst({ where: { userId: invite.referrerId, reason: 'REFERRAL_BONUS', refType: 'User', refId: referee.id }, select: { id: true } });
  if (!legacy && bonus > 0n) {
    const run = (tx) => adjustPoints(invite.referrerId, bonus, 'REFERRAL_BONUS', {
      kind: 'REFERRAL_QUALIFIED', refType: 'User', refId: referee.id, idempotencyKey: `ref-bonus:${referee.id}`,
      note: 'Qualified referral',
    }, tx);
    await run(client);
  }
  const msg = [invite.referrerId, '🎉 إحالة مؤهلة', bonus > 0n && !legacy
    ? `أكمل ${referee.name} شروط الإحالة وحصلت على ${bonus} نقطة.`
    : `أكمل ${referee.name} شروط الإحالة. تحقق من مشاركاتك في عجلة الإحالات.`, 'reward', { event: 'REFERRAL_QUALIFIED' }];
  if (Array.isArray(notes)) notes.push(msg);
}

/** Called after e-mail verification (same transaction client) and by the periodic sweep. */
async function qualifyInviteForReferee(client, refereeId, cfg, notes = null) {
  const invite = await client.referralInvite.findUnique({ where: { refereeId } });
  return qualifyInvite(client, invite, cfg, new Date(), notes);
}

async function sweepPending(limit = 200) {
  const cfg = await getConfig();
  const pending = await prisma.referralInvite.findMany({ where: { status: 'PENDING' }, orderBy: { createdAt: 'asc' }, take: limit });
  let promoted = 0;
  // eslint-disable-next-line global-require
  const { notify } = require('./notifications.service');
  for (const inv of pending) {
    const notes = [];
    try {
      const ok = await prisma.$transaction((tx) => qualifyInvite(tx, inv, cfg, new Date(), notes), { timeout: 15000, maxWait: 10000 });
      if (ok) promoted += 1;
    } catch (e) { console.warn('[referral] sweep error:', e.message); continue; }
    for (const n of notes) { try { await notify(...n); } catch (_) { /* best effort */ } }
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

// v1.5 shape kept for callers that only need the basic fields (the app now receives wheelRewards.publicPrize).
// v1.8: no chance of winning, ever.
function publicPrize(p) {
  return { id: p.id, label: p.label, points: String(p.points), type: p.type || 'POINTS', giftText: p.giftText || null, color: p.color };
}

async function activePrizes(client = prisma) {
  return client.referralWheelPrize.findMany({ where: { isActive: true, deletedAt: null }, orderBy: { sortOrder: 'asc' } });
}

/* ------------------------------------------------------------------ participations from referral levels */

/**
 * Converts the user's counted, not yet converted qualified referrals into participations, level by level
 * (idempotent: one row per user / rules epoch / cycle / level). Must run inside a transaction holding the user row lock.
 */
async function syncReferralCredits(tx, userId, cfg, now = new Date()) {
  // eslint-disable-next-line global-require
  const R = require('./wheelRewards.service');
  const rules = cfg.participation;
  const from = rules.countFrom ? new Date(rules.countFrom) : null;
  const since = from ? { gte: from } : undefined;
  const [qualified, adjAgg, user, legacyAgg, credits] = await Promise.all([
    tx.referralInvite.count({ where: { referrerId: userId, status: 'QUALIFIED', ...(since ? { qualifiedAt: since } : {}) } }),
    since ? tx.referralAdjustment.aggregate({ where: { userId, countsForRewards: true, createdAt: since }, _sum: { delta: true } }) : null,
    tx.user.findUnique({ where: { id: userId }, select: { referralAdjustReward: true } }),
    // spins made before v1.7 consumed invites directly (they have no participation); later spins only record a share
    tx.referralSpin.aggregate({ where: { userId, creditId: null, ...(since ? { createdAt: since } : {}) }, _sum: { invitesConsumed: true } }),
    tx.wheelSpinCredit.findMany({ where: { userId, wheel: 'REFERRAL', source: 'REFERRAL_LEVEL', ...(since ? { createdAt: since } : {}) }, select: { epoch: true, cycle: true, level: true, referralsUsed: true } }),
  ]);
  const adj = since ? Number((adjAgg && adjAgg._sum && adjAgg._sum.delta) || 0) : Number((user && user.referralAdjustReward) || 0);
  const counted = Math.max(0, qualified + adj);
  const legacyConsumed = Number((legacyAgg && legacyAgg._sum && legacyAgg._sum.invitesConsumed) || 0);
  const mine = credits.filter((c) => c.epoch === rules.epoch).sort((a, b) => a.cycle - b.cycle || a.level - b.level);
  const converted = credits.reduce((sum, c) => sum + Number(c.referralsUsed || 0), 0);
  const available = Math.max(0, counted - legacyConsumed - converted);
  const last = mine.length ? { cycle: mine[mine.length - 1].cycle, level: mine[mine.length - 1].level } : null;
  const plan = E.referralConversions(rules, available, last);
  let expiresAt = null;
  if (!rules.keepUnusedSpins) {
    const s = E.scheduleState(cfg, now.getTime());
    expiresAt = s.isOpen && s.closesAt && s.roundKey !== 'always' ? new Date(s.closesAt) : new Date(now.getTime() + rules.unusedSpinsValidDays * 86400000);
  }
  for (const g of plan.grants) {
    // eslint-disable-next-line no-await-in-loop
    await R.grantCreditsInTx(tx, {
      userId, wheel: 'REFERRAL', quantity: g.spins, source: 'REFERRAL_LEVEL', referralsUsed: g.referralsUsed,
      epoch: rules.epoch, cycle: g.cycle, level: g.level, expiresAt,
      idempotencyKey: `ref-level:${userId}:${rules.epoch}:${g.cycle}:${g.level}`,
      reason: `${g.referralsUsed} qualified referral(s) => ${g.spins} participation(s)`,
    });
  }
  return { counted, qualifiedReal: qualified, available: plan.remaining, next: plan.next, granted: plan.grants };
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

async function buildMe(client, userId, cfg, sched, sync = null) {
  // eslint-disable-next-line global-require
  const R = require('./wheelRewards.service');
  const c = await userCounts(client, userId);
  const now = new Date();
  const [spinsAvailable, rewards, spins] = await Promise.all([
    R.creditBalance(client, userId, 'REFERRAL', now),
    client.wheelReward.findMany({ where: { userId, wheel: 'REFERRAL' }, orderBy: { createdAt: 'desc' }, take: 20 }),
    client.referralSpin.findMany({ where: { userId }, orderBy: { createdAt: 'desc' }, take: 20 }),
  ]);
  let roundSpins = 0;
  const limited = roundLimited(cfg, sched.roundKey);
  if (limited) roundSpins = await client.referralSpin.count({ where: { userId, roundKey: sched.roundKey } });
  const roundOk = !(limited && roundSpins >= cfg.maxSpinsPerUserPerRound);
  const next = sync ? sync.next : null;
  const have = sync ? sync.available : 0;
  const missing = next ? Math.max(0, next.increment - have) : 0;
  const rewardBySpin = new Map(rewards.filter((r) => r.spinId).map((r) => [r.spinId, r]));
  // v1.5 meaning kept for older apps: invites used by the spins already made, the rest is "available"
  const required = cfg.requiredInvites;
  const legacyAvailable = Math.max(0, c.qualified - c.consumed);
  return {
    // v1.5 fields (older apps). canSpin = eligible (the app shows the schedule separately)
    totalInvites: c.qualified, invitedTotal: c.invitedTotal, qualifiedInvites: c.qualified, pendingInvites: c.pending,
    consumedInvites: c.consumed, availableInvites: legacyAvailable, requiredInvites: required,
    spinsCount: c.spinsCount, canSpin: spinsAvailable > 0 && roundOk,
    progressPct: Math.min(100, Math.floor((legacyAvailable / Math.max(1, required)) * 100)),
    displayInvites: c.displayQualified, adminAdjusted: c.adjustTotal, adminAdjustedForRewards: c.adjustReward,
    // v1.7
    spinsAvailable, roundLimitReached: !roundOk,
    referrals: {
      qualified: c.realQualified, counted: sync ? sync.counted : c.qualified, availableTowardNext: have, pending: c.pending,
      nextLevel: next ? { needed: next.increment, have, missing, spins: next.spins, threshold: next.threshold, cycle: next.cycle, level: next.level } : null,
      exhausted: !next,
    },
    wins: spins.map((s) => {
      const r = rewardBySpin.get(s.id);
      return { prizeLabel: s.prizeLabel, points: String(s.points), at: s.createdAt.toISOString(), type: s.prizeType || 'POINTS', reward: r ? R.rewardView(r) : null };
    }),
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

function participationView(cfg) {
  const p = cfg.participation;
  return { levels: p.levels, repeat: p.repeat, newReferralsOnly: !!p.countFrom, countFrom: p.countFrom, keepUnusedSpins: p.keepUnusedSpins, unusedSpinsValidDays: p.unusedSpinsValidDays };
}

async function status(userId, now = Date.now()) {
  // eslint-disable-next-line global-require
  const R = require('./wheelRewards.service');
  const cfg = await getConfig();
  const sched = scheduleView(cfg, now);
  // convert newly qualified referrals into participations (idempotent) so the numbers shown are exact
  const sync = await prisma.$transaction(async (tx) => { await lockUser(tx, userId); return syncReferralCredits(tx, userId, cfg, new Date(now)); }, { timeout: 15000, maxWait: 10000 });
  const prizes = await activePrizes();
  const { pool } = await R.availableFor(prisma, 'REFERRAL', userId, prizes, now);
  const me = await buildMe(prisma, userId, cfg, sched, sync);
  return {
    success: true, enabled: cfg.enabled,
    config: { requiredInvites: cfg.requiredInvites, title: cfg.title, description: cfg.description, terms: cfg.terms },
    participation: participationView(cfg),
    schedule: sched, me,
    prizes: R.segmentsView(pool),
    leaderboard: await leaderboardView(cfg, userId, { hasSpun: me.spinsCount > 0 }),
  };
}

async function spin(userId, requestId, now = Date.now(), features = null) {
  // eslint-disable-next-line global-require
  const R = require('./wheelRewards.service');
  // eslint-disable-next-line global-require
  const { getSettings } = require('./appSettings.service');
  if (!REQUEST_ID_RE.test(String(requestId || ''))) throw new AppError('requestId مطلوب (8-64 حرفاً).', 400, 'REQUEST_ID_REQUIRED');
  const cfg = await getConfig();
  const nowDate = new Date(now);

  const replay = async (rec) => {
    if (rec.userId !== userId) throw new AppError('requestId مستخدم من حساب آخر.', 409, 'REQUEST_ID_CONFLICT');
    const [prize, user, reward] = await Promise.all([
      prisma.referralWheelPrize.findUnique({ where: { id: rec.prizeId } }), prisma.user.findUnique({ where: { id: userId } }),
      rec.rewardId ? prisma.wheelReward.findUnique({ where: { id: rec.rewardId } }) : null,
    ]);
    const sched = scheduleView(cfg, now);
    return { success: true, replayed: true, prize: R.publicPrize(prize), reward: reward ? R.rewardView(reward) : null, points: String(rec.points), balance: String(user.points), me: await buildMe(prisma, userId, cfg, sched, null) };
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
  const { pool, isVip } = await R.availableFor(prisma, 'REFERRAL', userId, prizes, now);
  if (!pool.length) throw new AppError('لا توجد جوائز مفعّلة لعجلة الإحالة.', 503, 'NO_PRIZES');
  R.assertClientCanSpin(pool, features);
  const settings = await getSettings();

  let out;
  try {
    out = await prisma.$transaction(async (tx) => {
      await lockUser(tx, userId);
      const dup = await tx.referralSpin.findUnique({ where: { requestId } });
      if (dup) return { dup };
      const sync = await syncReferralCredits(tx, userId, cfg, nowDate);
      if (roundLimited(cfg, s.roundKey)) {
        const inRound = await tx.referralSpin.count({ where: { userId, roundKey: s.roundKey } });
        if (inRound >= cfg.maxSpinsPerUserPerRound) throw new AppError('استخدمت مشاركتك في هذه الجولة.', 429, 'ROUND_SPIN_LIMIT');
      }
      const credit = await R.useCreditInTx(tx, userId, 'REFERRAL', nowDate);
      if (!credit) {
        const n = sync.next;
        const msg = n ? `تحتاج ${n.increment} إحالة مؤهلة للحصول على ${n.spins} مشاركة. لديك الآن ${sync.available}.` : 'لا توجد مشاركات متاحة لك حالياً.';
        throw new AppError(msg, 403, 'NOT_ENOUGH_INVITES').withData({ available: sync.available, required: n ? n.increment : null, missing: n ? Math.max(0, n.increment - sync.available) : null, spinsAvailable: 0 });
      }
      const chosen = await R.drawInTx(tx, 'REFERRAL', pool, now, userId, isVip);
      if (!chosen) throw new AppError('لا توجد جوائز متاحة في عجلة الإحالة حالياً.', 503, 'NO_PRIZES');
      // the share of referrals this spin stands for (informational, keeps the v1.5 "consumed invites" numbers right)
      const share = credit.source === 'REFERRAL_LEVEL' && credit.quantity > 0
        ? Math.floor(credit.referralsUsed / credit.quantity) + (credit.usedCount === credit.quantity - 1 ? credit.referralsUsed % credit.quantity : 0)
        : 0;
      const spinId = crypto.randomUUID();
      const reward = await R.deliverInTx(tx, { wheel: 'REFERRAL', userId, prize: chosen, spinId, settings, now: nowDate });
      const credited = reward && (reward.prizeType === 'POINTS' || reward.prizeType === 'BONUS_POINTS' || reward.status === 'CONVERTED') ? BigInt(reward.points || 0) : 0n;
      const rec = await tx.referralSpin.create({
        data: {
          id: spinId, userId, prizeId: chosen.id, prizeLabel: chosen.label, points: credited, invitesConsumed: share, roundKey: s.roundKey, requestId,
          prizeType: E.prizeType(chosen), rewardId: reward ? reward.id : null, creditId: credit.id,
          drawAudit: chosen._draw || undefined,
        },
      });
      const user = await tx.user.findUnique({ where: { id: userId } });
      return { rec, user, reward, chosen };
    }, { timeout: 20000, maxWait: 10000 });
  } catch (e) {
    if (e && e.code === 'P2002') { // lost a race on the unique requestId -> behave as replay
      const again = await prisma.referralSpin.findUnique({ where: { requestId } });
      if (again) return replay(again);
    }
    throw e;
  }
  if (out.dup) return replay(out.dup);
  if (out.reward) await R.notifyReward(out.reward);
  const sched = scheduleView(cfg, now);
  const sync = await prisma.$transaction(async (tx) => { await lockUser(tx, userId); return syncReferralCredits(tx, userId, cfg, nowDate); }, { timeout: 15000, maxWait: 10000 });
  let vip = null;
  // eslint-disable-next-line global-require
  try { vip = await require('./vip.service').statusFor(out.user); } catch (_) { vip = null; }
  return {
    success: true, replayed: false, prize: R.publicPrize(out.chosen), reward: out.reward ? R.rewardView(out.reward) : null,
    points: String(out.rec.points), balance: String(out.user.points), me: await buildMe(prisma, userId, cfg, sched, sync), vip,
  };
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
  userCounts, activePrizes, publicPrize, lockUser, syncReferralCredits, participationView, _resetCacheForTests,
};
