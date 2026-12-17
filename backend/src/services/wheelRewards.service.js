/**
 * TIKBOZ v1.7 — wheel rewards, shared by the lucky wheel and the referral wheel.
 *
 *  - The SERVER alone chooses the prize: CSPRNG weighted pick (wheelEngine.pickWeighted) among the prizes this user
 *    can win right now (active, inside their dates, audience, stock, winners and per-user limits).
 *  - Everything a spin does happens in ONE database transaction that holds the user row lock: the participation is
 *    used, the stock is reserved (prize row lock), the reward row is written and the prize is delivered
 *    (points through the ledger with an idempotency key, VIP through vip.grantInTx). The result is stored before the
 *    app receives it; a repeated request id replays the stored result.
 *  - VIP prizes activate a REAL subscription (User.vipProUntil + VipSubscription history), so every server-side perk
 *    and the badge follow automatically. The admin chooses what happens when the winner is already VIP.
 *  - A VIP discount is a coupon (ACTIVE until used / expired). A custom gift waits for the admin (PENDING).
 *  - Participations (spins) granted by an admin or earned from referral levels live in WheelSpinCredit.
 */
const crypto = require('crypto');
const prisma = require('../config/db');
const { AppError } = require('../utils/errors');
const { adjustPoints } = require('./points.service');
const vip = require('./vip.service');
const E = require('./wheelEngine');

const DAY = 86400000;
const WHEELS = {
  LUCKY: { prizeModel: 'wheelPrize', spinModel: 'spinLog', label: 'عجلة الحظ' },
  REFERRAL: { prizeModel: 'referralWheelPrize', spinModel: 'referralSpin', label: 'عجلة الإحالات' },
};
const NEW_ONLY_TYPES = ['VIP_DAYS', 'VIP_DISCOUNT', 'VIP_UPGRADE', 'CUSTOM'];
const REWARD_STATUSES = ['DELIVERED', 'ACTIVE', 'RESERVED', 'USED', 'EXPIRED', 'PENDING', 'CONVERTED', 'CANCELLED'];
const TYPE_AR = {
  POINTS: 'نقاط مجانية', BONUS_POINTS: 'نقاط إضافية', VIP_DAYS: 'اشتراك VIP', VIP_DISCOUNT: 'خصم على VIP',
  VIP_UPGRADE: 'ترقية VIP', CUSTOM: 'هدية مخصصة', NOTHING: 'لا يوجد فوز',
};

const iso = (d) => (d ? new Date(d).toISOString() : null);
const big = (v) => (v == null ? '0' : String(v));
const wheelKey = (w) => { const k = String(w || '').toUpperCase(); if (k === 'MAIN') return 'LUCKY'; if (!WHEELS[k]) throw new AppError('عجلة غير معروفة', 400, 'WHEEL_UNKNOWN'); return k; };

/* ------------------------------------------------------------------ client features (apps before 1.7) */

/** Features announced by the app: header `X-TIKBOZ-Features: a,b` and/or body.clientFeatures. */
function clientFeatures(req) {
  const out = new Set();
  const h = req && req.headers ? (req.headers['x-tikboz-features'] || req.headers['X-TIKBOZ-Features']) : '';
  String(h || '').split(',').map((x) => x.trim()).filter(Boolean).forEach((x) => out.add(x));
  const b = req && req.body && Array.isArray(req.body.clientFeatures) ? req.body.clientFeatures : [];
  b.forEach((x) => out.add(String(x)));
  return out;
}

/** An app before 1.7 cannot show VIP / discount / custom prizes correctly: it must update before spinning them. */
function assertClientCanSpin(pool, features) {
  if (features && features.has('wheel-v2')) return;
  // the STORED type: a "GIFT" made before 1.7 is understood by older apps, a new "CUSTOM" gift is not
  if (pool.some((p) => NEW_ONLY_TYPES.includes(String(p.type || 'POINTS').toUpperCase()))) {
    throw new AppError('حدّث تطبيق TIKBOZ لاستخدام العجلة الجديدة وجوائز VIP.', 426, 'APP_UPDATE_REQUIRED');
  }
}

/* ------------------------------------------------------------------ prizes */

async function loadPrizes(client, wheel) {
  return client[WHEELS[wheel].prizeModel].findMany({ where: { isActive: true, deletedAt: null }, orderBy: { sortOrder: 'asc' } });
}

/**
 * What the app receives for one prize. Never the admin-only fields (target user list) and, since v1.8, never the
 * weight or the chance of winning: the odds live on the server and in the admin panel only.
 */
function publicPrize(p) {
  const type = E.prizeType(p);
  return {
    id: p.id, label: p.label, type, typeLabel: TYPE_AR[type], points: big(p.points), giftText: p.giftText || null,
    color: p.color,
    description: p.description || null, imageUrl: p.imageUrl || null, icon: p.icon || null,
    vipDays: p.vipDays == null ? null : p.vipDays, vipPlanKey: p.vipPlanKey || null, discountPct: p.discountPct == null ? null : p.discountPct,
    isOffer: !!p.isOffer, endsAt: iso(p.endsAt),
    stockLeft: p.stockTotal == null ? null : Math.max(0, Number(p.stockTotal) - Number(p.stockUsed || 0)),
  };
}

async function winsByPrize(client, userId, wheel, prizeIds) {
  if (!prizeIds.length) return new Map();
  const rows = await client.wheelReward.groupBy({ by: ['prizeId'], where: { userId, wheel, source: 'SPIN', prizeId: { in: prizeIds } }, _count: { _all: true } });
  return new Map(rows.map((r) => [r.prizeId, r._count._all]));
}

/** Prizes this user can win right now, + the context used to decide it. */
async function availableFor(client, wheel, userId, prizes, nowMs) {
  const user = await client.user.findUnique({ where: { id: userId }, select: { id: true, vipProUntil: true } });
  const isVip = vip.isActive(user, new Date(nowMs));
  const limited = prizes.filter((p) => p.maxWinners != null || p.maxWinsPerUser != null).map((p) => p.id);
  const wins = await winsByPrize(client, userId, wheel, limited);
  const ctxFor = (p) => ({ nowMs, isVip, userId, userWins: wins.get(p.id) || 0, userIsWinner: (wins.get(p.id) || 0) > 0 });
  const pool = prizes.filter((p) => E.prizeUnavailableReason(p, ctxFor(p)) === null);
  return { pool, isVip, ctxFor };
}

/** Segments the app draws (exactly the pool the server draws from). No odds: they are never sent to users. */
function segmentsView(pool) {
  return pool.map((p) => publicPrize(p));
}

async function lockPrize(tx, wheel, id) {
  if (wheel === 'LUCKY') await tx.$queryRaw`SELECT "id" FROM "WheelPrize" WHERE "id" = ${id} FOR UPDATE`;
  else await tx.$queryRaw`SELECT "id" FROM "ReferralWheelPrize" WHERE "id" = ${id} FOR UPDATE`;
}

/**
 * Draws inside the spin transaction. A prize with a stock / winners / per-user limit is re-checked under its row
 * lock and reserved; if another user took the last unit meanwhile it leaves the pool and the draw is repeated
 * among the remaining prizes (their odds scale up proportionally, as shown to the admin).
 */
async function drawInTx(tx, wheel, pool, nowMs, userId, isVip, randomInt) {
  let candidates = pool.slice();
  const attempts = [];
  // v1.8 draw audit: the exact pool (id + weight), the CSPRNG roll and the total of every attempt are stored with the
  // spin row (append-only), so the admin can re-check that each result follows the configured odds.
  const withAudit = (row) => {
    if (row) Object.defineProperty(row, '_draw', { value: { v: 1, algorithm: 'crypto.randomInt weighted', attempts, prizeId: row.id }, enumerable: false });
    return row;
  };
  const rnd = randomInt || crypto.randomInt;
  for (let attempt = 0; attempt < 6 && candidates.length; attempt += 1) {
    let roll = null;
    const snapshot = candidates.map((p) => ({ id: p.id, w: E.positiveWeight(p) }));
    const chosen = E.pickWeighted(candidates, (lo, hi) => { roll = rnd(lo, hi); return roll; });
    attempts.push({ pool: snapshot, total: snapshot.reduce((t, x) => t + x.w, 0), roll, picked: chosen ? chosen.id : null });
    if (!chosen) return null;
    const limited = chosen.stockTotal != null || chosen.maxWinners != null || chosen.maxWinsPerUser != null;
    if (!limited) return withAudit(chosen);
    await lockPrize(tx, wheel, chosen.id);
    const fresh = await tx[WHEELS[wheel].prizeModel].findUnique({ where: { id: chosen.id } });
    const userWins = await tx.wheelReward.count({ where: { userId, wheel, source: 'SPIN', prizeId: chosen.id } });
    const reason = E.prizeUnavailableReason(fresh, { nowMs, isVip, userId, userWins, userIsWinner: userWins > 0 });
    if (reason) { attempts[attempts.length - 1].rejected = reason; candidates = candidates.filter((p) => p.id !== chosen.id); continue; }
    const data = { stockUsed: { increment: 1 } };
    if (userWins === 0) data.winnersCount = { increment: 1 };
    await tx[WHEELS[wheel].prizeModel].update({ where: { id: chosen.id }, data });
    return withAudit(fresh);
  }
  return null;
}

/**
 * Re-checks a stored draw audit: replays the stored roll on the stored pool. true = the recorded prize is exactly the
 * one the odds and the roll give (used by the admin panel and the tests).
 */
function verifyDrawAudit(audit, prizeId) {
  if (!audit || !Array.isArray(audit.attempts) || !audit.attempts.length) return { ok: false, reason: 'NO_AUDIT' };
  for (const a of audit.attempts) {
    const total = a.pool.reduce((t, x) => t + Math.max(0, Number(x.w) || 0), 0);
    if (total !== a.total || !(a.roll >= 0 && a.roll < total)) return { ok: false, reason: 'BAD_ROLL' };
    let r = a.roll; let picked = null;
    for (const x of a.pool) { if (x.w <= 0) continue; if (r < x.w) { picked = x.id; break; } r -= x.w; }
    if (picked !== a.picked) return { ok: false, reason: 'MISMATCH' };
  }
  const last = audit.attempts[audit.attempts.length - 1];
  return last.picked === prizeId && !last.rejected ? { ok: true } : { ok: false, reason: 'WRONG_PRIZE' };
}

/* ------------------------------------------------------------------ participations (spin credits) */

function creditValid(c, now) { return c.usedCount < c.quantity && (!c.expiresAt || new Date(c.expiresAt) > now); }

async function creditBalance(client, userId, wheel, now = new Date()) {
  const rows = await client.wheelSpinCredit.findMany({ where: { userId, wheel }, select: { quantity: true, usedCount: true, expiresAt: true } });
  return rows.reduce((s, c) => s + (creditValid(c, now) ? c.quantity - c.usedCount : 0), 0);
}

/** Uses one unit of the participation that expires first (then the oldest). Caller holds the user row lock. */
async function useCreditInTx(tx, userId, wheel, now) {
  const rows = await tx.wheelSpinCredit.findMany({ where: { userId, wheel }, orderBy: { createdAt: 'asc' } });
  const valid = rows.filter((c) => creditValid(c, now))
    .sort((a, b) => (a.expiresAt ? new Date(a.expiresAt).getTime() : Infinity) - (b.expiresAt ? new Date(b.expiresAt).getTime() : Infinity));
  for (const c of valid) {
    const moved = await tx.wheelSpinCredit.updateMany({ where: { id: c.id, usedCount: c.usedCount }, data: { usedCount: { increment: 1 } } });
    if (moved.count === 1) return c;
  }
  return null;
}

async function grantCreditsInTx(tx, { userId, wheel, quantity, source, reason, actorId, idempotencyKey, expiresAt, referralsUsed = 0, epoch = null, cycle = null, level = null }) {
  return tx.wheelSpinCredit.create({
    data: {
      userId, wheel, quantity, source, reason: reason ? String(reason).slice(0, 300) : null, actorId: actorId || null,
      idempotencyKey: idempotencyKey ? String(idempotencyKey).slice(0, 190) : null, expiresAt: expiresAt || null,
      referralsUsed, epoch, cycle, level,
    },
  });
}

/* ------------------------------------------------------------------ delivery */

function lowestPlanKey(settings) {
  const list = vip.plansByTier(settings);
  return list.length ? list[0].key : null;
}

/**
 * Applies a VIP prize. Returns { status, policyApplied, subscription, user, points }.
 *  VIP_DAYS:  not VIP -> new subscription (prize plan or the lowest plan) for N days.
 *             already VIP -> admin policy: ADD_TO_END (new period after the current end), EXTEND_CURRENT (the current
 *             period ends N days later), UPGRADE_PLAN (higher plan now + N days), CONVERT_TO_POINTS (fallback points).
 *  VIP_UPGRADE: higher plan (prize plan or the next tier) for the remaining time + N days; not VIP -> that plan for
 *             N days; already on the highest plan -> N days added (or the fallback points when that is the policy).
 */
async function deliverVipInTx(tx, { userId, prize, type, settings, now, actor, rewardId = null, wheel = null }) {
  const user = await tx.user.findUnique({ where: { id: userId } });
  const active = vip.isActive(user, now);
  const days = Math.max(1, Math.floor(Number(prize.vipDays) || 0));
  const policy = E.VIP_POLICIES.includes(prize.existingVipPolicy) ? prize.existingVipPolicy : 'ADD_TO_END';
  const fallback = BigInt(prize.fallbackPoints || 0);
  const note = `Wheel prize: ${prize.label}`;
  // v1.8: a VIP won on a wheel is a reward: its source says which wheel (never mixed with paid Google Play VIP)
  const source = wheel === 'REFERRAL' ? 'REFERRAL_WHEEL' : 'LUCKY_WHEEL';
  const add = (kind, planKey) => vip.grantInTx(tx, { userId, days, planKey: planKey || null, kind, method: 'wheel', source, note, now, actor: null }, settings);
  const target = () => {
    if (prize.vipPlanKey && vip.planByKey(settings, prize.vipPlanKey) && (!active || vip.isHigherPlan(settings, prize.vipPlanKey, user.vipPlanKey))) return prize.vipPlanKey;
    const next = vip.nextHigherPlan(settings, active ? (user.vipPlanKey || null) : null);
    return next ? next.key : null;
  };
  const toPoints = async () => {
    if (fallback <= 0n) return null;
    await adjustPoints(userId, fallback, actor ? 'ADMIN_GRANT' : 'SPIN_REWARD', {
      kind: 'WHEEL_VIP_CONVERTED', refType: 'WheelReward', refId: rewardId, idempotencyKey: rewardId ? `wheel-reward:${rewardId}` : null,
      note: `${note} (converted to points)`, actorId: actor ? actor.id : null,
    }, tx);
    return { status: 'CONVERTED', policyApplied: 'CONVERT_TO_POINTS', points: fallback, subscription: null, user: await tx.user.findUnique({ where: { id: userId } }) };
  };

  if (type === 'VIP_DAYS') {
    if (!active) {
      const out = await add('WHEEL', (prize.vipPlanKey && vip.planByKey(settings, prize.vipPlanKey)) ? prize.vipPlanKey : (user.vipPlanKey || lowestPlanKey(settings)));
      return { status: 'DELIVERED', policyApplied: 'NEW', subscription: out.subscription, user: out.user, points: 0n };
    }
    if (policy === 'CONVERT_TO_POINTS') { const c = await toPoints(); if (c) return c; }
    if (policy === 'UPGRADE_PLAN') {
      const t = target();
      if (t) { const out = await add('WHEEL_UPGRADE', t); return { status: 'DELIVERED', policyApplied: 'UPGRADE_PLAN', subscription: out.subscription, user: out.user, points: 0n }; }
    }
    if (policy === 'EXTEND_CURRENT') {
      const cur = await tx.vipSubscription.findFirst({ where: { userId, status: 'ACTIVE' }, orderBy: { expiresAt: 'desc' } });
      const out = await add('WHEEL_EXTENSION', null);
      // a Google Play period is fixed by Google (a renewal would overwrite it): the won days stay in their own row
      if (cur && cur.source !== 'PLAY' && cur.method !== 'google_play') await tx.vipSubscription.update({ where: { id: cur.id }, data: { expiresAt: out.user.vipProUntil } });
      return { status: 'DELIVERED', policyApplied: 'EXTEND_CURRENT', subscription: out.subscription, user: out.user, points: 0n };
    }
    const out = await add('WHEEL', null);
    return { status: 'DELIVERED', policyApplied: 'ADD_TO_END', subscription: out.subscription, user: out.user, points: 0n };
  }

  // VIP_UPGRADE
  const t = target();
  if (t) {
    const out = await add('WHEEL_UPGRADE', t);
    return { status: 'DELIVERED', policyApplied: active ? 'UPGRADE_PLAN' : 'NEW', subscription: out.subscription, user: out.user, points: 0n };
  }
  if (policy === 'CONVERT_TO_POINTS') { const c = await toPoints(); if (c) return c; }
  const out = await add('WHEEL', null); // already on the highest plan: the days are added
  return { status: 'DELIVERED', policyApplied: 'ADD_TO_END', subscription: out.subscription, user: out.user, points: 0n };
}

/**
 * Creates the reward row of a won prize and delivers it (inside the caller's transaction).
 * Returns the reward row, or null for "no win".
 */
async function deliverInTx(tx, { wheel, userId, prize, spinId = null, settings, now = new Date(), source = 'SPIN', actor = null, reason = null, idempotencyKey = null }) {
  const type = E.prizeType(prize);
  if (type === 'NOTHING') return null;
  const id = crypto.randomUUID();
  const base = {
    id, userId, wheel, spinId, prizeId: prize.id || null, prizeType: type, label: String(prize.label || TYPE_AR[type]).slice(0, 120),
    vipDays: prize.vipDays == null ? null : prize.vipDays, vipPlanKey: prize.vipPlanKey || null,
    discountPct: prize.discountPct == null ? null : prize.discountPct, giftText: prize.giftText || null,
    source, actorId: actor ? actor.id : null, reason: reason ? String(reason).slice(0, 300) : null, isOffer: !!prize.isOffer,
    idempotencyKey: idempotencyKey ? String(idempotencyKey).slice(0, 190) : null,
  };
  const ledgerReason = source === 'SPIN' ? 'SPIN_REWARD' : 'ADMIN_GRANT';
  const wheelName = WHEELS[wheel] ? WHEELS[wheel].label : 'TIKBOZ';

  if (type === 'POINTS' || type === 'BONUS_POINTS') {
    const pts = BigInt(prize.points || 0);
    const row = await tx.wheelReward.create({ data: { ...base, points: pts, status: 'DELIVERED', deliveredAt: now } });
    if (pts > 0n) {
      await adjustPoints(userId, pts, ledgerReason, {
        kind: type === 'BONUS_POINTS' ? 'WHEEL_BONUS_POINTS' : 'WHEEL_POINTS',
        // a spin keeps pointing to its spin row (as before 1.7); an admin grant points to the reward
        refType: spinId ? (wheel === 'REFERRAL' ? 'ReferralSpin' : 'SpinLog') : 'WheelReward', refId: spinId || id,
        idempotencyKey: `wheel-reward:${id}`, actorId: actor ? actor.id : null, note: `${wheelName}: ${base.label}`,
      }, tx);
    }
    return row;
  }
  if (type === 'VIP_DAYS' || type === 'VIP_UPGRADE') {
    const out = await deliverVipInTx(tx, { userId, prize, type, settings, now, actor, rewardId: id, wheel });
    const row = await tx.wheelReward.create({
      data: {
        ...base, status: out.status, policyApplied: out.policyApplied, points: out.points || 0n,
        vipSubscriptionId: out.subscription ? out.subscription.id : null,
        vipUntilAfter: out.user && out.user.vipProUntil ? new Date(out.user.vipProUntil) : null,
        deliveredAt: now,
      },
    });
    return row;
  }
  if (type === 'VIP_DISCOUNT') {
    const days = Math.max(1, Math.min(365, Math.floor(Number(prize.rewardValidDays) || 30)));
    return tx.wheelReward.create({ data: { ...base, status: 'ACTIVE', expiresAt: new Date(now.getTime() + days * DAY) } });
  }
  // CUSTOM: an admin delivers it (and marks it delivered from "الفائزون")
  const validDays = prize.rewardValidDays ? Math.max(1, Math.min(365, Math.floor(Number(prize.rewardValidDays)))) : null;
  return tx.wheelReward.create({ data: { ...base, status: 'PENDING', expiresAt: validDays ? new Date(now.getTime() + validDays * DAY) : null } });
}

/* ------------------------------------------------------------------ views */

function effectiveStatus(r, now = new Date()) {
  if ((r.status === 'ACTIVE' || r.status === 'PENDING') && r.expiresAt && new Date(r.expiresAt) <= now && r.prizeType === 'VIP_DISCOUNT') return 'EXPIRED';
  return r.status;
}

function rewardView(r, now = new Date()) {
  return {
    id: r.id, wheel: r.wheel, type: r.prizeType, typeLabel: TYPE_AR[r.prizeType] || r.prizeType, label: r.label,
    points: big(r.points), vipDays: r.vipDays, vipPlanKey: r.vipPlanKey, discountPct: r.discountPct, giftText: r.giftText,
    status: effectiveStatus(r, now), policyApplied: r.policyApplied || null, vipUntilAfter: iso(r.vipUntilAfter),
    expiresAt: iso(r.expiresAt), deliveredAt: iso(r.deliveredAt), usedAt: iso(r.usedAt), source: r.source, isOffer: !!r.isOffer,
    createdAt: iso(r.createdAt), operationId: r.id,
  };
}

/** GET /api/my-rewards — the user's wallet: rewards of both wheels + admin grants, a summary and the spin history. */
async function myRewards(userId, { wheel = '', status = '', page = 1, limit = 30 } = {}) {
  const now = new Date();
  const take = Math.min(Math.max(Number(limit) || 30, 1), 100);
  const skip = (Math.max(Number(page) || 1, 1) - 1) * take;
  const where = { userId };
  if (wheel && WHEELS[String(wheel).toUpperCase()]) where.wheel = String(wheel).toUpperCase();
  if (status && REWARD_STATUSES.includes(String(status).toUpperCase())) where.status = String(status).toUpperCase();
  const [rows, total, all, luckySpins, refSpins, credits] = await Promise.all([
    prisma.wheelReward.findMany({ where, orderBy: { createdAt: 'desc' }, skip, take }),
    prisma.wheelReward.count({ where }),
    prisma.wheelReward.findMany({ where: { userId }, select: { prizeType: true, points: true, vipDays: true, status: true, expiresAt: true } }),
    prisma.spinLog.findMany({ where: { userId }, orderBy: { createdAt: 'desc' }, take: 30, include: { prize: { select: { label: true, type: true } } } }),
    prisma.referralSpin.findMany({ where: { userId }, orderBy: { createdAt: 'desc' }, take: 30 }),
    Promise.all([creditBalance(prisma, userId, 'LUCKY', now), creditBalance(prisma, userId, 'REFERRAL', now)]),
  ]);
  const pointsWon = all.filter((r) => ['POINTS', 'BONUS_POINTS'].includes(r.prizeType) || r.status === 'CONVERTED').reduce((s, r) => s + BigInt(r.points || 0), 0n);
  const vipDaysWon = all.filter((r) => E.VIP_TYPES.includes(r.prizeType) && r.status === 'DELIVERED').reduce((s, r) => s + Number(r.vipDays || 0), 0);
  const activeCoupons = all.filter((r) => r.prizeType === 'VIP_DISCOUNT' && effectiveStatus(r, now) === 'ACTIVE').length;
  const pendingGifts = all.filter((r) => r.status === 'PENDING').length;
  const history = [
    ...luckySpins.map((s) => ({ id: s.id, wheel: 'LUCKY', label: s.prizeLabel || (s.prize && s.prize.label) || '', type: s.prizeType || E.prizeType(s.prize || {}), points: big(s.points), rewardId: s.rewardId || null, at: iso(s.createdAt) })),
    ...refSpins.map((s) => ({ id: s.id, wheel: 'REFERRAL', label: s.prizeLabel, type: s.prizeType || 'POINTS', points: big(s.points), rewardId: s.rewardId || null, at: iso(s.createdAt) })),
  ].sort((a, b) => (a.at < b.at ? 1 : -1)).slice(0, 40);
  return {
    success: true, total, page: Math.max(Number(page) || 1, 1), limit: take,
    summary: { rewards: all.length, pointsWon: String(pointsWon), vipDaysWon, activeCoupons, pendingGifts, spinsAvailable: { lucky: credits[0], referral: credits[1] } },
    items: rows.map((r) => rewardView(r, now)),
    history,
  };
}

/** Notification after the transaction committed (best effort, never blocks the answer). */
async function notifyReward(reward) {
  if (!reward) return;
  try {
    // eslint-disable-next-line global-require
    const { notify } = require('./notifications.service');
    const t = reward.prizeType;
    let title = '🎉 مبروك! ربحت جائزة'; let body = reward.label;
    if (t === 'VIP_DAYS' || t === 'VIP_UPGRADE') {
      if (reward.status === 'CONVERTED') { title = '🎁 جائزتك تحوّلت إلى نقاط'; body = `أُضيفت ${reward.points} نقطة إلى رصيدك.`; }
      else { title = '👑 مبروك! تم تفعيل VIP'; body = `${reward.label} — نشط حتى ${reward.vipUntilAfter ? new Date(reward.vipUntilAfter).toISOString().slice(0, 10) : ''}`; }
    } else if (t === 'VIP_DISCOUNT') { title = '🏷️ ربحت خصماً على VIP'; body = `خصم ${reward.discountPct}% صالح حتى ${reward.expiresAt ? new Date(reward.expiresAt).toISOString().slice(0, 10) : ''}. تجده في «جوائزي».`; }
    else if (t === 'CUSTOM') { title = '🎁 ربحت هدية'; body = `${reward.label} — سيفعّلها فريق TIKBOZ في حسابك داخل التطبيق. تجدها في «جوائزي».`; }
    else { title = '🎉 مبروك!'; body = `ربحت ${reward.points} نقطة من ${WHEELS[reward.wheel] ? WHEELS[reward.wheel].label : 'العجلة'}.`; }
    await notify(reward.userId, title, body, 'reward', { event: 'WHEEL_REWARD', rewardId: reward.id, wheel: reward.wheel, type: t });
  } catch (e) { console.warn('[wheel] reward notification failed:', e.message); }
}

/* ------------------------------------------------------------------ VIP discount coupons */

/** Reserves an ACTIVE discount of this user for a VIP request (same transaction that creates the request). */
async function reserveDiscountInTx(tx, { userId, rewardId, planKey, subscriptionId, now = new Date() }) {
  await tx.$queryRaw`SELECT "id" FROM "WheelReward" WHERE "id" = ${rewardId} FOR UPDATE`;
  const r = await tx.wheelReward.findUnique({ where: { id: rewardId } });
  if (!r || r.userId !== userId || r.prizeType !== 'VIP_DISCOUNT') throw new AppError('الخصم غير موجود.', 404, 'DISCOUNT_NOT_FOUND');
  if (effectiveStatus(r, now) !== 'ACTIVE') throw new AppError('هذا الخصم مستخدم أو منتهي الصلاحية.', 409, 'DISCOUNT_NOT_ACTIVE');
  if (r.vipPlanKey && planKey && r.vipPlanKey !== planKey) throw new AppError('هذا الخصم خاص بباقة VIP أخرى.', 400, 'DISCOUNT_WRONG_PLAN');
  const moved = await tx.wheelReward.updateMany({ where: { id: rewardId, status: 'ACTIVE' }, data: { status: 'RESERVED', usedRef: subscriptionId } });
  if (moved.count !== 1) throw new AppError('هذا الخصم مستخدم أو منتهي الصلاحية.', 409, 'DISCOUNT_NOT_ACTIVE');
  return r;
}

/** After the admin decided a VIP request: the reserved discount becomes USED (approved) or ACTIVE again (rejected). */
async function settleDiscountForSubscription(client, subscriptionId, approved, now = new Date()) {
  if (approved) return client.wheelReward.updateMany({ where: { usedRef: subscriptionId, status: 'RESERVED' }, data: { status: 'USED', usedAt: now } });
  return client.wheelReward.updateMany({ where: { usedRef: subscriptionId, status: 'RESERVED' }, data: { status: 'ACTIVE', usedRef: null } });
}

function discountedPrice(priceCents, pct) {
  const p = Math.max(0, Math.min(90, Math.floor(Number(pct) || 0)));
  return Math.max(0, Math.round(Number(priceCents) * (100 - p) / 100));
}

async function sweepExpiredRewards(now = new Date()) {
  const r = await prisma.wheelReward.updateMany({ where: { status: 'ACTIVE', prizeType: 'VIP_DISCOUNT', expiresAt: { lte: now } }, data: { status: 'EXPIRED' } });
  return r.count;
}

module.exports = {
  verifyDrawAudit,
  WHEELS, NEW_ONLY_TYPES, REWARD_STATUSES, TYPE_AR, wheelKey, clientFeatures, assertClientCanSpin,
  loadPrizes, publicPrize, availableFor, segmentsView, drawInTx, lockPrize,
  creditBalance, useCreditInTx, grantCreditsInTx, creditValid,
  deliverInTx, deliverVipInTx, rewardView, effectiveStatus, myRewards, notifyReward,
  reserveDiscountInTx, settleDiscountForSubscription, discountedPrice, sweepExpiredRewards, lowestPlanKey,
};
