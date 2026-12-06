/**
 * Referral management (TIKBOZ v1.6).
 *
 * Real referrals stay what they are: one ReferralInvite row per invited person (PENDING / QUALIFIED / REJECTED).
 * Admin changes are NEVER fake users: each one is a ReferralAdjustment row (append-only, idempotent) and the
 * user keeps two cached sums:
 *   referralAdjustTotal   every admin adjustment          -> shown everywhere (referrals page, stats, profile)
 *   referralAdjustReward  only adjustments the admin allowed to count for rewards -> wheel spins, milestones,
 *                         contest/leaderboard (a prize competition)
 * Example: 20 real qualified referrals + admin adds 10 -> the app shows 30 at once (read from the server).
 */
const prisma = require('../config/db');
const { AppError } = require('../utils/errors');
const { getSettings } = require('./appSettings.service');
const { adjustPoints } = require('./points.service');

const TYPES = { ADD: 'ADMIN_ADJUSTMENT', DEDUCT: 'CORRECTION', SET: 'CORRECTION', RESET: 'RESET' };

async function realCounts(client, userId) {
  const [total, qualified, pending, rejected] = await Promise.all([
    client.referralInvite.count({ where: { referrerId: userId } }),
    client.referralInvite.count({ where: { referrerId: userId, status: 'QUALIFIED' } }),
    client.referralInvite.count({ where: { referrerId: userId, status: 'PENDING' } }),
    client.referralInvite.count({ where: { referrerId: userId, status: 'REJECTED' } }),
  ]);
  return { total, qualified, pending, rejected };
}

/** The numbers every screen shows (app + admin) — one definition, computed on the server. */
async function statsFor(client, user) {
  const real = await realCounts(client, user.id);
  const adjust = Number(user.referralAdjustTotal || 0);
  const adjustReward = Number(user.referralAdjustReward || 0);
  const settings = await getSettings(client);
  const program = settings.referralProgram || {};
  const rewardCount = Math.max(0, real.qualified + adjustReward);
  const next = program.milestonesEnabled ? (program.milestones || []).find((m) => m.count > rewardCount) || null : null;
  const prev = program.milestonesEnabled ? (program.milestones || []).filter((m) => m.count <= rewardCount).pop() || null : null;
  return {
    real,
    adminAdjustment: adjust,
    adminAdjustmentForRewards: adjustReward,
    invitedCount: Math.max(0, real.total + adjust),          // "عدد المدعوين"
    successfulCount: Math.max(0, real.qualified + adjust),   // "الإحالات الناجحة"
    pendingCount: real.pending,
    rewardCount,                                              // counted for rewards / competitions
    milestones: program.milestonesEnabled ? program.milestones : [],
    nextMilestone: next,
    progressPct: next ? Math.min(100, Math.round(((rewardCount - (prev ? prev.count : 0)) / (next.count - (prev ? prev.count : 0))) * 100)) : 100,
  };
}

/**
 * Pays every milestone reached and not yet paid (once per user and milestone: UNIQUE + idempotency key).
 * Returns the total paid. Must run inside the caller's transaction.
 */
async function payMilestones(tx, userId, rewardCount, settings, actorId = null) {
  const program = settings.referralProgram || {};
  if (!program.milestonesEnabled) return 0n;
  let paid = 0n;
  for (const m of program.milestones || []) {
    if (m.count > rewardCount || !(m.points > 0)) continue;
    // eslint-disable-next-line no-await-in-loop
    const exists = await tx.referralMilestoneAward.findUnique({ where: { userId_milestone: { userId, milestone: m.count } } });
    if (exists) continue;
    // eslint-disable-next-line no-await-in-loop
    await tx.referralMilestoneAward.create({ data: { userId, milestone: m.count, points: BigInt(m.points) } });
    // eslint-disable-next-line no-await-in-loop
    await adjustPoints(userId, BigInt(m.points), 'REFERRAL_BONUS', { kind: 'REFERRAL_MILESTONE', refType: 'ReferralMilestone', refId: String(m.count), idempotencyKey: `ref-milestone:${userId}:${m.count}`, actorId, note: `Referral milestone ${m.count}` }, tx);
    paid += BigInt(m.points);
  }
  return paid;
}

/** Called when a real invite becomes QUALIFIED (same transaction client). */
async function onInviteQualified(client, referrerId) {
  const settings = await getSettings(client);
  if (!settings.referralProgram?.milestonesEnabled) return 0n;
  const user = await client.user.findUnique({ where: { id: referrerId }, select: { id: true, referralAdjustReward: true } });
  if (!user) return 0n;
  const real = await client.referralInvite.count({ where: { referrerId, status: 'QUALIFIED' } });
  return payMilestones(client, referrerId, real + Number(user.referralAdjustReward || 0), settings);
}

/**
 * Admin adjustment. op: ADD | DEDUCT | SET | RESET. amount: positive integer (SET: the exact new count).
 * countsForRewards: does this adjustment count for rewards (wheel, milestones, contest)? default = settings.
 * RESET needs the 'referrals_reset' permission (checked by the controller) and confirm === 'RESET'.
 */
async function adjust({ userId, op, amount, reason, countsForRewards, idempotencyKey, confirm, actor }) {
  const OP = String(op || '').toUpperCase();
  if (!TYPES[OP]) throw new AppError('نوع العملية غير صالح', 400, 'REFERRAL_BAD_OP');
  const why = String(reason || '').trim();
  if (why.length < 3) throw new AppError('اكتب سبب التعديل (3 أحرف على الأقل)', 400, 'REFERRAL_REASON_REQUIRED');
  const key = String(idempotencyKey || '').trim();
  if (!/^[A-Za-z0-9:_-]{8,120}$/.test(key)) throw new AppError('idempotencyKey مطلوب', 400, 'IDEMPOTENCY_KEY_REQUIRED');
  let n = 0;
  if (OP !== 'RESET') {
    n = Number.parseInt(amount, 10);
    if (!Number.isFinite(n) || n < (OP === 'SET' ? 0 : 1) || n > 1000000) throw new AppError('أدخل عدداً صحيحاً صالحاً', 400, 'REFERRAL_BAD_AMOUNT');
  } else if (confirm !== 'RESET') {
    throw new AppError('لإعادة التعيين اكتب RESET للتأكيد', 400, 'REFERRAL_RESET_CONFIRM');
  }
  const settings = await getSettings();
  const counts = countsForRewards === undefined || countsForRewards === null
    ? Boolean(settings.referralProgram?.adminAdjustmentsCountForRewards)
    : Boolean(countsForRewards);
  const fullKey = `refadj:${actor.id}:${key}`;

  const prior = await prisma.referralAdjustment.findUnique({ where: { idempotencyKey: fullKey } });
  if (prior) return { duplicate: true, adjustment: prior };

  try {
    return await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${userId} FOR UPDATE`;
      const user = await tx.user.findUnique({ where: { id: userId } });
      if (!user || user.deletedAt) throw new AppError('المستخدم غير موجود', 404, 'USER_NOT_FOUND');
      const real = await realCounts(tx, userId);
      const before = Math.max(0, real.qualified + Number(user.referralAdjustTotal || 0));
      let delta;
      if (OP === 'ADD') delta = n;
      else if (OP === 'DEDUCT') delta = -Math.min(n, before);
      else if (OP === 'SET') delta = n - before;
      else delta = -before;
      if (delta === 0) throw new AppError('لا يوجد تغيير: العدد مطابق بالفعل', 400, 'REFERRAL_NO_CHANGE');
      const after = before + delta;

      const data = { referralAdjustTotal: { increment: delta } };
      if (counts) data.referralAdjustReward = { increment: delta };
      const updated = await tx.user.update({ where: { id: userId }, data });

      let rewardPoints = 0n;
      if (counts && delta > 0) {
        rewardPoints = await payMilestones(tx, userId, Math.max(0, real.qualified + Number(updated.referralAdjustReward || 0)), settings, actor.id);
      }
      const row = await tx.referralAdjustment.create({
        data: {
          userId, delta, type: TYPES[OP], reason: why.slice(0, 500), countBefore: before, countAfter: after,
          countsForRewards: counts, rewardGranted: rewardPoints > 0n, rewardPoints, actorId: actor.id, idempotencyKey: fullKey,
        },
      });
      await tx.adminLog.create({ data: { actorId: actor.id, action: `REFERRAL_${OP}`, target: userId, details: { adjustmentId: row.id, delta, before, after, countsForRewards: counts, rewardPoints: rewardPoints.toString(), reason: why }, ip: actor.lastIp || '' } });
      return { duplicate: false, adjustment: row, stats: await statsFor(tx, updated) };
    });
  } catch (err) {
    if (err && err.code === 'P2002') {
      const again = await prisma.referralAdjustment.findUnique({ where: { idempotencyKey: fullKey } });
      if (again) return { duplicate: true, adjustment: again };
    }
    throw err;
  }
}

/** Admin screen: user, real + adjusted numbers, referees (real people only), rewards, adjustment log. */
async function adminView(userId) {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, name: true, email: true, referralCode: true, referralAdjustTotal: true, referralAdjustReward: true, deletedAt: true, createdAt: true } });
  if (!user) throw new AppError('المستخدم غير موجود', 404, 'USER_NOT_FOUND');
  const [stats, invites, adjustments, rewardsAgg, milestones] = await Promise.all([
    statsFor(prisma, user),
    prisma.referralInvite.findMany({ where: { referrerId: userId }, orderBy: { createdAt: 'desc' }, take: 100, include: { referee: { select: { id: true, name: true, email: true, createdAt: true, emailVerified: true } } } }),
    prisma.referralAdjustment.findMany({ where: { userId }, orderBy: { createdAt: 'desc' }, take: 100 }),
    prisma.pointLog.aggregate({ where: { userId, reason: 'REFERRAL_BONUS' }, _sum: { delta: true } }),
    prisma.referralMilestoneAward.findMany({ where: { userId }, orderBy: { milestone: 'asc' } }),
  ]);
  const actorIds = [...new Set(adjustments.map((a) => a.actorId))];
  const actors = actorIds.length ? await prisma.user.findMany({ where: { id: { in: actorIds } }, select: { id: true, name: true, email: true } }) : [];
  const byId = new Map(actors.map((a) => [a.id, a]));
  return {
    user,
    stats,
    totalReferralRewards: String(rewardsAgg._sum.delta || 0n),
    referees: invites.map((i) => ({ id: i.id, status: i.status, isLegacy: i.isLegacy, qualifiedAt: i.qualifiedAt, createdAt: i.createdAt, rejectReason: i.rejectReason, referee: i.referee })),
    adjustments: adjustments.map((a) => ({ ...a, rewardPoints: String(a.rewardPoints), actor: byId.get(a.actorId) || { id: a.actorId } })),
    milestones: milestones.map((m) => ({ ...m, points: String(m.points) })),
  };
}

async function listAdjustments({ page = 1, limit = 50 } = {}) {
  const take = Math.min(Math.max(Number(limit) || 50, 1), 200);
  const skip = (Math.max(Number(page) || 1, 1) - 1) * take;
  const [rows, total] = await Promise.all([
    prisma.referralAdjustment.findMany({ orderBy: { createdAt: 'desc' }, take, skip, include: { user: { select: { id: true, name: true, email: true } } } }),
    prisma.referralAdjustment.count(),
  ]);
  return { total, items: rows.map((a) => ({ ...a, rewardPoints: String(a.rewardPoints) })) };
}

module.exports = { realCounts, statsFor, payMilestones, onInviteQualified, adjust, adminView, listAdjustments };
