/**
 * Admin points management (TIKBOZ v1.6): search a user, see the full points picture, adjust one user, grant a
 * group (with a preview of the recipients count and the total BEFORE executing), read the ledger.
 * Every change goes through adjustPoints(): atomic, ledger row with before/after + admin + reason, idempotent.
 */
const crypto = require('crypto');
const prisma = require('../config/db');
const { AppError } = require('../utils/errors');
const { adjustPoints } = require('./points.service');

const MAX_SINGLE = 100000000n;
const ADJUST_TYPES = {
  GRANT: { sign: 1n, reason: 'ADMIN_GRANT', kind: 'ADMIN_GRANT' },
  DEDUCT: { sign: -1n, reason: 'ADMIN_DEDUCT', kind: 'ADMIN_DEDUCT' },
  GIFT: { sign: 1n, reason: 'ADMIN_GRANT', kind: 'ADMIN_GIFT' },
  VIP_REWARD: { sign: 1n, reason: 'ADMIN_GRANT', kind: 'VIP_REWARD' },
  COMPENSATION: { sign: 1n, reason: 'ADMIN_GRANT', kind: 'COMPENSATION' },
};

const big = (v) => {
  try {
    const s = String(v == null ? '' : v).trim();
    if (!/^-?\d{1,12}$/.test(s)) return null;
    return BigInt(s);
  } catch (_) { return null; }
};
const s = (v) => (typeof v === 'bigint' ? v.toString() : v);

/** Search by e-mail, name, user id or referral code. */
async function searchUsers(q, limit = 20) {
  const term = String(q || '').trim();
  if (term.length < 2) return [];
  const rows = await prisma.user.findMany({
    where: {
      deletedAt: null,
      OR: [
        { id: term },
        { referralCode: term.toUpperCase() },
        { email: { contains: term, mode: 'insensitive' } },
        { name: { contains: term, mode: 'insensitive' } },
      ],
    },
    take: Math.min(Math.max(Number(limit) || 20, 1), 50),
    orderBy: { createdAt: 'desc' },
    select: { id: true, name: true, email: true, role: true, status: true, points: true, vipProUntil: true, vipPlanKey: true, referralCode: true, createdAt: true },
  });
  const now = new Date();
  return rows.map((u) => ({ ...u, points: s(u.points), vip: Boolean(u.vipProUntil && u.vipProUntil > now) }));
}

/** Everything the "individual points" screen shows. */
async function userPointsProfile(userId) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, name: true, email: true, role: true, status: true, points: true, totalEarned: true, totalSpent: true, vipProUntil: true, vipPlanKey: true, referralCode: true, createdAt: true, deletedAt: true },
  });
  if (!user) throw new AppError('المستخدم غير موجود', 404, 'USER_NOT_FOUND');
  const [logs, purchases, rewardsAgg] = await Promise.all([
    prisma.pointLog.findMany({ where: { userId }, orderBy: { createdAt: 'desc' }, take: 50 }),
    prisma.purchase.findMany({ where: { userId }, orderBy: { createdAt: 'desc' }, take: 20, select: { id: true, status: true, priceCents: true, currency: true, method: true, pointsGiven: true, createdAt: true, approvedAt: true, refundedAt: true, providerRef: true, reference: true } }),
    prisma.pointLog.aggregate({ where: { userId, delta: { gt: 0n }, reason: { notIn: ['PURCHASE', 'REFUND'] } }, _sum: { delta: true } }),
  ]);
  const actorIds = [...new Set(logs.map((l) => l.actorId).filter(Boolean))];
  const actors = actorIds.length ? await prisma.user.findMany({ where: { id: { in: actorIds } }, select: { id: true, name: true, email: true } }) : [];
  const actorById = new Map(actors.map((a) => [a.id, a]));
  const now = new Date();
  return {
    user: { ...user, points: s(user.points), totalEarned: s(user.totalEarned), totalSpent: s(user.totalSpent), vip: Boolean(user.vipProUntil && user.vipProUntil > now) },
    totals: { earned: s(user.totalEarned), used: s(user.totalSpent), rewards: s(rewardsAgg._sum.delta || 0n) },
    logs: logs.map((l) => ({ ...l, delta: s(l.delta), balanceAfter: s(l.balanceAfter), balanceBefore: l.balanceBefore == null ? null : s(l.balanceBefore), actor: l.actorId ? (actorById.get(l.actorId) || { id: l.actorId }) : null })),
    purchases: purchases.map((p) => ({ ...p, pointsGiven: s(p.pointsGiven) })),
  };
}

/**
 * Adjust ONE user. body: { type: GRANT|DEDUCT|GIFT|VIP_REWARD|COMPENSATION, amount, reason, idempotencyKey }
 * A reason is mandatory. The same idempotency key never pays twice (double click, network retry).
 */
async function adjustUser({ userId, type, amount, reason, idempotencyKey, actor }) {
  const def = ADJUST_TYPES[String(type || '').toUpperCase()];
  if (!def) throw new AppError('نوع العملية غير صالح', 400, 'POINTS_BAD_TYPE');
  const n = big(amount);
  if (n == null || n <= 0n || n > MAX_SINGLE) throw new AppError('أدخل عدداً صحيحاً موجباً (حتى 100,000,000)', 400, 'POINTS_BAD_AMOUNT');
  const why = String(reason || '').trim();
  if (why.length < 3) throw new AppError('اكتب سبب العملية (3 أحرف على الأقل)', 400, 'POINTS_REASON_REQUIRED');
  const key = String(idempotencyKey || '').trim();
  if (!/^[A-Za-z0-9:_-]{8,120}$/.test(key)) throw new AppError('idempotencyKey مطلوب', 400, 'IDEMPOTENCY_KEY_REQUIRED');

  const target = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, deletedAt: true } });
  if (!target || target.deletedAt) throw new AppError('المستخدم غير موجود', 404, 'USER_NOT_FOUND');

  const delta = def.sign * n;
  let user;
  try {
    user = await adjustPoints(userId, delta, def.reason, {
      kind: def.kind, actorId: actor.id, note: why.slice(0, 500), refType: 'Admin', refId: actor.id,
      idempotencyKey: `admin:${actor.id}:${key}`,
    });
  } catch (err) {
    if (err.message === 'INSUFFICIENT_POINTS') throw new AppError('لا يمكن الخصم: الرصيد أقل من المبلغ', 400, 'INSUFFICIENT_POINTS');
    if (err.message === 'USER_NOT_FOUND') throw new AppError('المستخدم غير موجود', 404, 'USER_NOT_FOUND');
    if (err.message === 'IDEMPOTENCY_KEY_REUSED') throw new AppError('مفتاح العملية مستخدم لمستخدم آخر', 409, 'IDEMPOTENCY_KEY_REUSED');
    throw err;
  }
  if (!user._duplicate) {
    await prisma.adminLog.create({ data: { actorId: actor.id, action: `POINTS_${def.kind}`, target: userId, details: { amount: n.toString(), delta: delta.toString(), reason: why, balanceBefore: s(user._log.balanceBefore), balanceAfter: s(user._log.balanceAfter), logId: user._log.id }, ip: actor.lastIp || '' } });
  }
  return { duplicate: user._duplicate, balance: s(user.points), log: { ...user._log, delta: s(user._log.delta), balanceAfter: s(user._log.balanceAfter), balanceBefore: s(user._log.balanceBefore) } };
}

/* ------------------------------------------------------------------ group grants */

/**
 * audience: { mode: 'ONE'|'MANY'|'ALL'|'VIP'|'REGULAR'|'FILTER', userIds?: [], emails?: [],
 *             filter?: { minPoints, maxPoints, createdAfter, createdBefore, countryCode, gender, emailVerified, activeWithinDays } }
 * Banned and deleted accounts never receive a group grant. Staff accounts are excluded.
 */
function audienceWhere(audience, now = new Date()) {
  const a = audience || {};
  const where = { deletedAt: null, role: 'USER', status: { not: 'BANNED' } };
  const mode = String(a.mode || '').toUpperCase();
  if (mode === 'ONE' || mode === 'MANY') {
    const ids = Array.isArray(a.userIds) ? a.userIds.map(String).filter(Boolean).slice(0, 5000) : [];
    const emails = Array.isArray(a.emails) ? a.emails.map((e) => String(e).trim().toLowerCase()).filter(Boolean).slice(0, 5000) : [];
    if (!ids.length && !emails.length) throw new AppError('حدد مستخدماً واحداً على الأقل', 400, 'AUDIENCE_EMPTY');
    if (mode === 'ONE' && ids.length + emails.length !== 1) throw new AppError('اختر مستخدماً واحداً فقط', 400, 'AUDIENCE_ONE');
    where.OR = [...(ids.length ? [{ id: { in: ids } }] : []), ...(emails.length ? [{ email: { in: emails } }] : [])];
  } else if (mode === 'VIP') where.vipProUntil = { gt: now };
  else if (mode === 'REGULAR') where.OR = [{ vipProUntil: null }, { vipProUntil: { lte: now } }];
  else if (mode === 'FILTER') {
    const f = a.filter || {};
    const and = [];
    const minP = big(f.minPoints); const maxP = big(f.maxPoints);
    if (minP != null) and.push({ points: { gte: minP } });
    if (maxP != null) and.push({ points: { lte: maxP } });
    if (f.createdAfter) and.push({ createdAt: { gte: new Date(f.createdAfter) } });
    if (f.createdBefore) and.push({ createdAt: { lte: new Date(f.createdBefore) } });
    if (f.countryCode) and.push({ countryCode: String(f.countryCode).toUpperCase().slice(0, 2) });
    if (['MALE', 'FEMALE'].includes(f.gender)) and.push({ gender: f.gender });
    if (f.emailVerified === true || f.emailVerified === false) and.push({ emailVerified: f.emailVerified });
    if (Number(f.activeWithinDays) > 0) and.push({ lastLoginAt: { gte: new Date(now.getTime() - Number(f.activeWithinDays) * 86400000) } });
    if (f.vip === true) and.push({ vipProUntil: { gt: now } });
    if (f.vip === false) and.push({ OR: [{ vipProUntil: null }, { vipProUntil: { lte: now } }] });
    if (!and.length) throw new AppError('أضف شرطاً واحداً على الأقل للفلتر', 400, 'AUDIENCE_FILTER_EMPTY');
    where.AND = and;
  } else if (mode !== 'ALL') throw new AppError('نوع الجمهور غير صالح', 400, 'AUDIENCE_BAD_MODE');
  return where;
}

function batchInput({ audience, amount, reason }) {
  const n = big(amount);
  if (n == null || n <= 0n || n > 1000000n) throw new AppError('المبلغ لكل مستخدم يجب أن يكون بين 1 و 1,000,000', 400, 'POINTS_BAD_AMOUNT');
  const why = String(reason || '').trim();
  if (why.length < 3) throw new AppError('اكتب سبب المنحة (3 أحرف على الأقل)', 400, 'POINTS_REASON_REQUIRED');
  return { n, why, where: audienceWhere(audience) };
}

/** Preview: how many users, how many points in total, a few names. Nothing is paid. */
async function previewBatch(input) {
  const { n, where } = batchInput(input);
  const [count, sample] = await Promise.all([
    prisma.user.count({ where }),
    prisma.user.findMany({ where, take: 10, orderBy: { createdAt: 'asc' }, select: { id: true, name: true, email: true } }),
  ]);
  return { recipients: count, amountPerUser: n.toString(), totalPoints: (n * BigInt(count)).toString(), sample, confirmToken: confirmToken(input, count) };
}

/** Binds a confirmation to exactly what was previewed (audience + amount + count). */
function confirmToken(input, count) {
  const payload = JSON.stringify({ a: input.audience, n: String(input.amount), r: String(input.reason || '').trim(), c: count });
  return crypto.createHash('sha256').update(payload).digest('hex').slice(0, 32);
}

/**
 * Creates the batch (idempotent on idempotencyKey) and processes it in chunks. Each user is paid through
 * adjustPoints with the key "<batch>:<userId>": a crash or a resume can never pay anybody twice.
 */
async function createBatch({ audience, amount, reason, idempotencyKey, confirm, actor }) {
  const { n, why, where } = batchInput({ audience, amount, reason });
  const key = String(idempotencyKey || '').trim();
  if (!/^[A-Za-z0-9:_-]{8,120}$/.test(key)) throw new AppError('idempotencyKey مطلوب', 400, 'IDEMPOTENCY_KEY_REQUIRED');
  const existing = await prisma.pointBatch.findUnique({ where: { idempotencyKey: key } });
  if (existing) return { batch: existing, duplicate: true };
  const count = await prisma.user.count({ where });
  if (!confirm || confirm !== confirmToken({ audience, amount, reason }, count)) {
    throw new AppError('عدد المستلمين تغيّر أو لم يتم التأكيد. اعرض المعاينة من جديد ثم أكّد.', 409, 'BATCH_CONFIRM_MISMATCH').withData({ recipients: count });
  }
  if (count === 0) throw new AppError('لا يوجد مستخدمون مطابقون', 400, 'AUDIENCE_EMPTY');
  let batch;
  try {
    batch = await prisma.pointBatch.create({ data: { idempotencyKey: key, audience: audience || {}, amount: n, reason: why.slice(0, 500), kind: 'BULK_GRANT', status: 'PENDING', totalUsers: count, createdById: actor.id } });
  } catch (err) {
    if (err && err.code === 'P2002') return { batch: await prisma.pointBatch.findUnique({ where: { idempotencyKey: key } }), duplicate: true };
    throw err;
  }
  await prisma.adminLog.create({ data: { actorId: actor.id, action: 'POINTS_BULK_CREATE', target: batch.id, details: { audience, amount: n.toString(), reason: why, recipients: count, total: (n * BigInt(count)).toString() }, ip: actor.lastIp || '' } });
  // Small groups are paid before answering; large ones continue in the background (progress: GET batches/:id).
  if (count <= 300) return { batch: await processBatch(batch.id), duplicate: false };
  setImmediate(() => { processBatch(batch.id).catch((e) => console.error('[points] batch failed:', e.message)); });
  return { batch, duplicate: false, background: true };
}

async function processBatch(batchId, { chunk = 200 } = {}) {
  // PENDING / FAILED, or RUNNING but silent for 10 minutes (the server restarted mid-way): safe to (re)start,
  // users already paid are skipped by their idempotency key.
  const stale = new Date(Date.now() - 10 * 60 * 1000);
  const claimed = await prisma.pointBatch.updateMany({
    where: { id: batchId, OR: [{ status: { in: ['PENDING', 'FAILED'] } }, { status: 'RUNNING', updatedAt: { lt: stale } }] },
    data: { status: 'RUNNING', lastError: null },
  });
  let batch = await prisma.pointBatch.findUnique({ where: { id: batchId } });
  if (!batch) throw new AppError('الدفعة غير موجودة', 404, 'BATCH_NOT_FOUND');
  if (claimed.count !== 1) return batch; // another worker runs it, or it is finished
  const where = audienceWhere(batch.audience);
  let cursor = null;
  let processed = 0; let granted = 0; let skipped = 0; let total = 0n;
  try {
    for (;;) {
      // eslint-disable-next-line no-await-in-loop
      const users = await prisma.user.findMany({ where: cursor ? { AND: [where, { id: { gt: cursor } }] } : where, orderBy: { id: 'asc' }, take: chunk, select: { id: true } });
      if (!users.length) break;
      for (const u of users) {
        processed += 1;
        try {
          // a duplicate means "already paid by THIS batch" (resume after a restart): counted as granted, not paid twice
          // eslint-disable-next-line no-await-in-loop
          await adjustPoints(u.id, BigInt(batch.amount), 'ADMIN_GRANT', { kind: 'BULK_GRANT', batchId: batch.id, actorId: batch.createdById, refType: 'PointBatch', refId: batch.id, note: batch.reason, idempotencyKey: `batch:${batch.id}:${u.id}` });
          granted += 1; total += BigInt(batch.amount);
        } catch (e) {
          if (e.message !== 'USER_NOT_FOUND') throw e;
          skipped += 1; // account removed meanwhile
        }
      }
      cursor = users[users.length - 1].id;
      // eslint-disable-next-line no-await-in-loop
      await prisma.pointBatch.update({ where: { id: batch.id }, data: { processedUsers: processed, grantedUsers: granted, skippedUsers: skipped, totalPoints: total } });
    }
    batch = await prisma.pointBatch.update({ where: { id: batch.id }, data: { status: 'DONE', processedUsers: processed, grantedUsers: granted, skippedUsers: skipped, totalPoints: total, finishedAt: new Date() } });
  } catch (err) {
    batch = await prisma.pointBatch.update({ where: { id: batch.id }, data: { status: 'FAILED', lastError: String(err.message || err).slice(0, 300), processedUsers: processed, grantedUsers: granted, skippedUsers: skipped, totalPoints: total } });
  }
  return batch;
}

async function listBatches(limit = 30) {
  const rows = await prisma.pointBatch.findMany({ orderBy: { createdAt: 'desc' }, take: Math.min(Number(limit) || 30, 100) });
  return rows.map((b) => ({ ...b, amount: s(b.amount), totalPoints: s(b.totalPoints) }));
}

/** Ledger (read-only). Filters: userId, kind, reason, actorId, from, to. */
async function ledger({ userId, kind, reason, actorId, from, to, page = 1, limit = 50 } = {}) {
  const where = {};
  if (userId) where.userId = String(userId);
  if (kind) where.kind = String(kind);
  if (reason) where.reason = String(reason);
  if (actorId) where.actorId = String(actorId);
  if (from || to) where.createdAt = { ...(from ? { gte: new Date(from) } : {}), ...(to ? { lte: new Date(to) } : {}) };
  const take = Math.min(Math.max(Number(limit) || 50, 1), 200);
  const skip = (Math.max(Number(page) || 1, 1) - 1) * take;
  const [rows, total] = await Promise.all([
    prisma.pointLog.findMany({ where, orderBy: { createdAt: 'desc' }, take, skip, include: { user: { select: { id: true, name: true, email: true } } } }),
    prisma.pointLog.count({ where }),
  ]);
  const actorIds = [...new Set(rows.map((l) => l.actorId).filter(Boolean))];
  const actors = actorIds.length ? await prisma.user.findMany({ where: { id: { in: actorIds } }, select: { id: true, name: true, email: true } }) : [];
  const byId = new Map(actors.map((a) => [a.id, a]));
  return {
    total, page: Math.max(Number(page) || 1, 1), limit: take,
    items: rows.map((l) => ({ ...l, delta: s(l.delta), balanceAfter: s(l.balanceAfter), balanceBefore: l.balanceBefore == null ? null : s(l.balanceBefore), actor: l.actorId ? (byId.get(l.actorId) || { id: l.actorId }) : null })),
  };
}

module.exports = { ADJUST_TYPES, searchUsers, userPointsProfile, adjustUser, audienceWhere, previewBatch, createBatch, processBatch, listBatches, ledger, confirmToken };
