/**
 * VIP (TIKBOZ v1.6) — one system, built on the existing User.vipProUntil + VipSubscription rows.
 *
 *  - A user is VIP while User.vipProUntil > now: every perk check on the server uses that, so the badge and the
 *    perks disappear by themselves at expiry (no job needed for correctness).
 *  - Every grant / extension / renewal / suspension / cancellation is a VipSubscription row (history) + an
 *    AdminLog entry when an admin did it.
 *  - Suspension stores the remaining time; resuming gives it back.
 *  - VIP rewards (daily, login, renewal, gift on grant) are paid at most once per user/kind/day
 *    (VipRewardClaim UNIQUE + ledger idempotency key).
 */
const prisma = require('../config/db');
const { AppError } = require('../utils/errors');
const { getSettings } = require('./appSettings.service');
const { adjustPoints } = require('./points.service');

const DAY = 86400000;

function planByKey(settings, key) {
  return (settings.vipPro?.plans || []).find((p) => p.key === key) || null;
}

function startOfUtcDay(d = new Date()) {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

function isActive(user, now = new Date()) {
  return Boolean(user && user.vipProUntil && new Date(user.vipProUntil) > now);
}

function publicPlan(p) {
  if (!p) return null;
  return {
    key: p.key, name: p.name, durationDays: p.durationDays, bonusPerTask: p.bonusPerTask,
    perks: p.perks || [], icon: p.icon || '👑', color: p.color || '#F5B300', badge: p.badge || '',
    description: p.description || '', enabled: p.enabled !== false, sortOrder: p.sortOrder,
  };
}

/** App-facing VIP state (the icon in the profile and every badge come from this). */
async function statusFor(user, settings = null, now = new Date()) {
  settings = settings || await getSettings();
  const active = settings.vipPro?.enabled !== false && isActive(user, now);
  const plan = active ? planByKey(settings, user.vipPlanKey) : null;
  const r = settings.vipPro?.rewards || {};
  let claimedToday = [];
  if (active && (r.dailyPoints > 0 || r.loginPoints > 0)) {
    const rows = await prisma.vipRewardClaim.findMany({ where: { userId: user.id, dayKey: startOfUtcDay(now) }, select: { kind: true } });
    claimedToday = rows.map((x) => x.kind);
  }
  // where the VIP that covers today comes from (v2.0: always free — a wheel prize, a team grant or older history)
  let source = null;
  if (active) {
    const rows = await prisma.vipSubscription.findMany({ where: { userId: user.id, status: 'ACTIVE', expiresAt: { gt: now } }, select: { source: true, startsAt: true }, take: 50 });
    const cover = rows.find((r) => !r.startsAt || r.startsAt <= now);
    source = cover ? (cover.source || 'ADMIN') : 'LEGACY';
  }
  return {
    enabled: settings.vipPro?.enabled !== false,
    active,
    source,
    free: true, // v2.0: VIP cannot be bought
    until: active ? new Date(user.vipProUntil).toISOString() : null,
    daysLeft: active ? Math.max(0, Math.ceil((new Date(user.vipProUntil).getTime() - now.getTime()) / DAY)) : 0,
    planKey: active ? (user.vipPlanKey || null) : null,
    plan: publicPlan(plan),
    badge: active ? { icon: (plan && plan.icon) || '👑', color: (plan && plan.color) || '#F5B300', label: (plan && plan.name) || 'VIP' } : null,
    rewards: {
      dailyPoints: r.dailyPoints || 0,
      loginPoints: r.loginPoints || 0,
      dailyAvailable: active && r.dailyPoints > 0 && !claimedToday.includes('DAILY'),
      loginAvailable: active && r.loginPoints > 0 && !claimedToday.includes('LOGIN'),
    },
  };
}

async function logAdmin(tx, actor, action, target, details) {
  if (!actor) return;
  await tx.adminLog.create({ data: { actorId: actor.id, action, target, details, ip: actor.lastIp || '' } });
}

/**
 * Grant / extend / renew / gift VIP.
 * opts: { userId, planKey?, days?, endAt?, startAt?, kind: ADMIN_GRANT|GIFT|EXTENSION|RENEWAL|WHEEL*,
 *         method?, note?, actor? }  (v2.0: VIP is free, nothing is paid)
 * - endAt: explicit end date (admin "set start/end"); otherwise days (or the plan duration) are added to
 *   max(now, current end) so a running subscription is extended, never shortened.
 * grantInTx runs inside the caller's transaction (the wheel delivers VIP atomically with the spin row).
 * opts.source records where the VIP period comes from (LUCKY_WHEEL | REFERRAL_WHEEL | ADMIN).
 */
// PLAY / LEGACY_MANUAL only describe history rows written before v2.0 (paid VIP no longer exists).
const SOURCES = ['LUCKY_WHEEL', 'REFERRAL_WHEEL', 'ADMIN', 'LEGACY', 'PLAY', 'LEGACY_MANUAL'];
const NEW_SOURCES = ['LUCKY_WHEEL', 'REFERRAL_WHEEL', 'ADMIN'];
function sourceForKind(kind) {
  return kind.startsWith('WHEEL') ? 'LUCKY_WHEEL' : 'ADMIN';
}

async function grantInTx(tx, opts, settings) {
  const now = opts.now ? new Date(opts.now) : new Date();
  const kind = String(opts.kind || 'ADMIN_GRANT');
  if (['PLAY', 'PAID', 'RENEWAL_PAID'].includes(kind)) throw new AppError('VIP لم يعد قابلاً للشراء.', 410, 'PAYMENTS_REMOVED');
  const source = NEW_SOURCES.includes(opts.source) ? opts.source : sourceForKind(kind);
  const plan = opts.planKey ? planByKey(settings, opts.planKey) : null;
  if (opts.planKey && !plan) throw new AppError('باقة VIP غير موجودة', 400, 'VIP_PLAN_NOT_FOUND');

  await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${opts.userId} FOR UPDATE`;
  const user = await tx.user.findUnique({ where: { id: opts.userId } });
  if (!user || user.deletedAt) throw new AppError('المستخدم غير موجود', 404, 'USER_NOT_FOUND');

  let startsAt;
  let expiresAt;
  if (opts.endAt) {
    expiresAt = new Date(opts.endAt);
    startsAt = opts.startAt ? new Date(opts.startAt) : now;
    if (Number.isNaN(expiresAt.getTime()) || Number.isNaN(startsAt.getTime())) throw new AppError('تاريخ غير صالح', 400, 'VIP_BAD_DATE');
    if (expiresAt <= now) throw new AppError('تاريخ النهاية يجب أن يكون في المستقبل', 400, 'VIP_END_IN_PAST');
    if (startsAt >= expiresAt) throw new AppError('تاريخ البداية يجب أن يسبق النهاية', 400, 'VIP_BAD_RANGE');
  } else {
    const days = Math.round(Number(opts.days || (plan && plan.durationDays) || 30));
    if (!Number.isFinite(days) || days < 1 || days > 3650) throw new AppError('المدة يجب أن تكون بين 1 و 3650 يوماً', 400, 'VIP_BAD_DURATION');
    startsAt = isActive(user, now) ? new Date(user.vipProUntil) : now;
    expiresAt = new Date(startsAt.getTime() + days * DAY);
  }
  const durationDays = Math.max(1, Math.round((expiresAt.getTime() - startsAt.getTime()) / DAY));

  // v2.0: every VIP period is free (price 0); the row is the history of who granted it and why
  const sub = await tx.vipSubscription.create({
    data: {
      userId: user.id, status: 'ACTIVE', startsAt, expiresAt, kind, durationDays, source,
      planKey: plan ? plan.key : (user.vipPlanKey || null),
      priceCents: 0,
      method: String(opts.method || (kind.startsWith('WHEEL') ? 'wheel' : 'admin_grant')).slice(0, 40),
      notes: opts.note ? JSON.stringify({ note: String(opts.note).slice(0, 500) }) : null,
      actorId: opts.actor ? opts.actor.id : null,
    },
  });
  const planKey = (plan ? plan.key : null) || sub.planKey || user.vipPlanKey || null;
  const wasActive = isActive(user, now);
  const updated = await tx.user.update({ where: { id: user.id }, data: { vipProUntil: expiresAt, vipPlanKey: planKey } });

  // rewards configured by the admin (each one at most once per subscription row). A wheel prize is already the
  // reward, so it never triggers the renewal / gift points.
  const rw = settings.vipPro?.rewards || {};
  const paid = [];
  const fromWheel = kind.startsWith('WHEEL');
  const renewal = !fromWheel && (wasActive || kind === 'RENEWAL' || kind === 'EXTENSION');
  if (renewal && rw.renewalPoints > 0) {
    await adjustPoints(user.id, BigInt(rw.renewalPoints), 'ADMIN_GRANT', { kind: 'VIP_RENEWAL', refType: 'VipSubscription', refId: sub.id, idempotencyKey: `vip-renewal:${sub.id}`, actorId: opts.actor ? opts.actor.id : null, note: 'VIP renewal reward' }, tx);
    paid.push({ kind: 'VIP_RENEWAL', points: rw.renewalPoints });
  }
  if (['ADMIN_GRANT', 'GIFT'].includes(kind) && rw.grantGiftPoints > 0) {
    await adjustPoints(user.id, BigInt(rw.grantGiftPoints), 'ADMIN_GRANT', { kind: 'VIP_GIFT', refType: 'VipSubscription', refId: sub.id, idempotencyKey: `vip-gift:${sub.id}`, actorId: opts.actor ? opts.actor.id : null, note: 'VIP gift' }, tx);
    paid.push({ kind: 'VIP_GIFT', points: rw.grantGiftPoints });
  }
  await logAdmin(tx, opts.actor, `VIP_${kind}`, user.id, { subscriptionId: sub.id, planKey, startsAt, expiresAt, durationDays, note: opts.note || null, rewards: paid });
  return { user: updated, subscription: sub, rewards: paid, wasActive };
}

async function grant(opts) {
  const settings = await getSettings();
  return prisma.$transaction((tx) => grantInTx(tx, opts, settings));
}

/** Plans ordered from the lowest to the highest tier (perk level first, then the admin's order). */
function plansByTier(settings) {
  return (settings.vipPro?.plans || []).filter((p) => p && p.enabled !== false)
    .slice().sort((a, b) => (Number(a.bonusPerTask) || 0) - (Number(b.bonusPerTask) || 0) || (Number(a.sortOrder) || 0) - (Number(b.sortOrder) || 0));
}

/** The next plan above `currentKey` (null when there is none). Without a current plan: the lowest plan. */
function nextHigherPlan(settings, currentKey) {
  const list = plansByTier(settings);
  if (!list.length) return null;
  const i = list.findIndex((p) => p.key === currentKey);
  if (i < 0) return currentKey ? null : list[0];
  // v1.9: the next LEVEL (more perks), not the same level for a longer period (monthly -> yearly is not an upgrade)
  const level = Number(list[i].bonusPerTask) || 0;
  return list.slice(i + 1).find((p) => (Number(p.bonusPerTask) || 0) > level) || null;
}

/** true when plan `a` is a higher tier than plan `b`. */
function isHigherPlan(settings, aKey, bKey) {
  const list = plansByTier(settings);
  const ia = list.findIndex((p) => p.key === aKey);
  const ib = list.findIndex((p) => p.key === bKey);
  return ia >= 0 && (ib < 0 || ia > ib);
}

/** Suspend: perks stop now, the remaining time is kept for resume(). */
async function suspend({ userId, reason, actor }) {
  const now = new Date();
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${userId} FOR UPDATE`;
    const user = await tx.user.findUnique({ where: { id: userId } });
    if (!user) throw new AppError('المستخدم غير موجود', 404, 'USER_NOT_FOUND');
    if (!isActive(user, now)) throw new AppError('لا يوجد اشتراك VIP نشط لإيقافه', 400, 'VIP_NOT_ACTIVE');
    const remainingMs = BigInt(new Date(user.vipProUntil).getTime() - now.getTime());
    let sub = await tx.vipSubscription.findFirst({ where: { userId, status: 'ACTIVE' }, orderBy: { expiresAt: 'desc' } });
    if (!sub) {
      sub = await tx.vipSubscription.create({ data: { userId, status: 'ACTIVE', startsAt: null, expiresAt: user.vipProUntil, kind: 'LEGACY', method: 'legacy', priceCents: 0, planKey: user.vipPlanKey || null } });
    }
    const updatedSub = await tx.vipSubscription.update({ where: { id: sub.id }, data: { status: 'SUSPENDED', suspendedAt: now, remainingMs, notes: reason ? JSON.stringify({ suspendReason: String(reason).slice(0, 300) }) : sub.notes } });
    // other ACTIVE rows of the same user are covered by the stored remaining time
    await tx.vipSubscription.updateMany({ where: { userId, status: 'ACTIVE' }, data: { status: 'SUSPENDED', suspendedAt: now } });
    const updated = await tx.user.update({ where: { id: userId }, data: { vipProUntil: now } });
    await logAdmin(tx, actor, 'VIP_SUSPEND', userId, { subscriptionId: sub.id, remainingMs: remainingMs.toString(), reason: reason || null });
    return { user: updated, subscription: updatedSub };
  });
}

async function resume({ userId, actor }) {
  const now = new Date();
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${userId} FOR UPDATE`;
    const sub = await tx.vipSubscription.findFirst({ where: { userId, status: 'SUSPENDED', remainingMs: { not: null } }, orderBy: { suspendedAt: 'desc' } });
    if (!sub) throw new AppError('لا يوجد اشتراك موقوف لاستئنافه', 400, 'VIP_NOT_SUSPENDED');
    const expiresAt = new Date(now.getTime() + Number(sub.remainingMs));
    const updatedSub = await tx.vipSubscription.update({ where: { id: sub.id }, data: { status: 'ACTIVE', expiresAt, remainingMs: null } });
    await tx.vipSubscription.updateMany({ where: { userId, status: 'SUSPENDED' }, data: { status: 'CANCELLED', cancelledAt: now } });
    const updated = await tx.user.update({ where: { id: userId }, data: { vipProUntil: expiresAt, vipPlanKey: sub.planKey || undefined } });
    await logAdmin(tx, actor, 'VIP_RESUME', userId, { subscriptionId: sub.id, expiresAt });
    return { user: updated, subscription: updatedSub };
  });
}

async function cancel({ userId, reason, actor }) {
  const now = new Date();
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${userId} FOR UPDATE`;
    const user = await tx.user.findUnique({ where: { id: userId } });
    if (!user) throw new AppError('المستخدم غير موجود', 404, 'USER_NOT_FOUND');
    const touched = await tx.vipSubscription.updateMany({ where: { userId, status: { in: ['ACTIVE', 'SUSPENDED'] } }, data: { status: 'CANCELLED', cancelledAt: now } });
    if (!isActive(user, now) && touched.count === 0) throw new AppError('لا يوجد اشتراك VIP لإلغائه', 400, 'VIP_NOT_ACTIVE');
    const updated = await tx.user.update({ where: { id: userId }, data: { vipProUntil: isActive(user, now) ? now : user.vipProUntil, vipPlanKey: null } });
    await logAdmin(tx, actor, 'VIP_CANCEL', userId, { cancelledRows: touched.count, reason: reason || null });
    return { user: updated };
  });
}

/** Subscribers list for the admin panel. filter: active | expiring | expired | suspended | all */
async function listSubscribers({ filter = 'active', q = '', days = 7, page = 1, limit = 50, source = '' } = {}) {
  const now = new Date();
  const take = Math.min(Math.max(Number(limit) || 50, 1), 200);
  const skip = (Math.max(Number(page) || 1, 1) - 1) * take;
  const where = { deletedAt: null };
  if (filter === 'active') where.vipProUntil = { gt: now };
  else if (filter === 'expiring') where.vipProUntil = { gt: now, lte: new Date(now.getTime() + Math.min(Math.max(Number(days) || 7, 1), 90) * DAY) };
  else if (filter === 'expired') where.vipProUntil = { lte: now, not: null };
  else if (filter === 'suspended') {
    const rows = await prisma.vipSubscription.findMany({ where: { status: 'SUSPENDED' }, select: { userId: true }, take: 1000 });
    where.id = { in: [...new Set(rows.map((r) => r.userId))] };
  } else where.OR = [{ vipProUntil: { not: null } }];
  // by source of the current VIP — REWARD (wheels) | ADMIN | a single source
  const src = String(source || '').toUpperCase();
  if (src) {
    const sources = src === 'REWARD' ? ['LUCKY_WHEEL', 'REFERRAL_WHEEL'] : [src];
    const rows = await prisma.vipSubscription.findMany({ where: { status: 'ACTIVE', expiresAt: { gt: now }, source: { in: sources } }, select: { userId: true }, take: 5000 });
    const ids = [...new Set(rows.map((r) => r.userId))];
    where.id = where.id && where.id.in ? { in: where.id.in.filter((x) => ids.includes(x)) } : { in: ids };
  }
  const term = String(q || '').trim();
  if (term) {
    const or = [{ email: { contains: term, mode: 'insensitive' } }, { name: { contains: term, mode: 'insensitive' } }, { id: term }];
    if (where.OR) { where.AND = [{ OR: where.OR }, { OR: or }]; delete where.OR; } else where.OR = or;
  }
  const [items, total] = await Promise.all([
    prisma.user.findMany({ where, orderBy: { vipProUntil: filter === 'expired' ? 'desc' : 'asc' }, take, skip, select: { id: true, name: true, email: true, vipProUntil: true, vipPlanKey: true, status: true, points: true } }),
    prisma.user.count({ where }),
  ]);
  const subRows = items.length ? await prisma.vipSubscription.findMany({ where: { userId: { in: items.map((u) => u.id) } }, orderBy: { createdAt: 'desc' }, select: { userId: true, status: true, source: true, method: true, kind: true, startsAt: true, expiresAt: true } }) : [];
  const byUser = new Map();
  for (const r of subRows) { if (!byUser.has(r.userId)) byUser.set(r.userId, []); byUser.get(r.userId).push(r); }
  const srcOf = (r) => (r.source || (r.method === 'google_play' ? 'PLAY' : r.kind && r.kind.startsWith('WHEEL') ? 'LUCKY_WHEEL' : r.kind === 'PAID' ? 'LEGACY_MANUAL' : 'ADMIN'));
  return {
    total, page: Math.max(Number(page) || 1, 1), limit: take,
    items: items.map((u) => {
      const rows = byUser.get(u.id) || [];
      const covering = rows.find((r) => r.status === 'ACTIVE' && r.expiresAt > now && (!r.startsAt || r.startsAt <= now));
      return {
        ...u, points: String(u.points), active: isActive(u, now), daysLeft: isActive(u, now) ? Math.ceil((new Date(u.vipProUntil) - now) / DAY) : 0,
        source: isActive(u, now) ? (covering ? srcOf(covering) : 'LEGACY') : (rows[0] ? srcOf(rows[0]) : null),
        sources: [...new Set(rows.filter((r) => r.status === 'ACTIVE').map(srcOf))],
      };
    }),
  };
}

/** Daily / login VIP reward (once per UTC day and kind). */
async function claimReward(user, kind) {
  const k = String(kind || '').toUpperCase();
  if (!['DAILY', 'LOGIN'].includes(k)) throw new AppError('نوع مكافأة غير معروف', 400, 'VIP_REWARD_KIND');
  const settings = await getSettings();
  if (settings.vipPro?.enabled === false || !isActive(user)) throw new AppError('هذه المكافأة لمشتركي VIP فقط', 403, 'VIP_REQUIRED');
  const points = Number(k === 'DAILY' ? settings.vipPro?.rewards?.dailyPoints : settings.vipPro?.rewards?.loginPoints) || 0;
  if (points <= 0) throw new AppError('هذه المكافأة غير مفعّلة حالياً', 400, 'VIP_REWARD_DISABLED');
  const dayKey = startOfUtcDay();
  try {
    return await prisma.$transaction(async (tx) => {
      await tx.vipRewardClaim.create({ data: { userId: user.id, kind: k, dayKey, points: BigInt(points) } });
      const updated = await adjustPoints(user.id, BigInt(points), 'ADMIN_GRANT', { kind: `VIP_${k}`, refType: 'VipRewardClaim', idempotencyKey: `vip-${k.toLowerCase()}:${user.id}:${dayKey.toISOString().slice(0, 10)}`, note: `VIP ${k.toLowerCase()} reward` }, tx);
      return { points, balance: String(updated.points) };
    });
  } catch (err) {
    if (err && err.code === 'P2002') throw new AppError('حصلت على هذه المكافأة اليوم بالفعل', 409, 'VIP_REWARD_ALREADY_CLAIMED');
    throw err;
  }
}

/**
 * Marks subscription rows whose period is over as EXPIRED (history only; perks already stopped at vipProUntil).
 * v1.8: the user is told once, when the last covering row ends (not when an earlier, stacked row ends).
 */
async function sweepExpired(now = new Date()) {
  const due = await prisma.vipSubscription.findMany({ where: { status: 'ACTIVE', expiresAt: { lte: now } }, select: { id: true, userId: true }, take: 5000 });
  if (!due.length) return 0;
  const r = await prisma.vipSubscription.updateMany({ where: { id: { in: due.map((d) => d.id) }, status: 'ACTIVE' }, data: { status: 'EXPIRED' } });
  const userIds = [...new Set(due.map((d) => d.userId))];
  const ended = await prisma.user.findMany({ where: { id: { in: userIds }, deletedAt: null, OR: [{ vipProUntil: null }, { vipProUntil: { lte: now } }] }, select: { id: true } });
  if (ended.length) {
    const { notify } = require('./notifications.service');
    for (const u of ended) {
      await notify(u.id, '👑 انتهت مدة VIP', 'انتهت مدة VIP الخاصة بك. يمكنك الفوز بأيام VIP مجاناً من العجلة.', 'info', { event: 'VIP_EXPIRED' }).catch(() => {});
    }
  }
  return r.count;
}


module.exports = { SOURCES, planByKey, publicPlan, isActive, statusFor, grant, grantInTx, plansByTier, nextHigherPlan, isHigherPlan, suspend, resume, cancel, listSubscribers, claimReward, sweepExpired };
