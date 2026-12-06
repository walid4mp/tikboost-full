/**
 * The "+5" task bonus (TIKBOZ v1.6) — computed by the SERVER for each executor, from the admin settings
 * (settings.taskBonus). Paid as its own ledger row (kind TASK_BONUS, idempotency key per task) so limits
 * (per day / per week / total / cool-down) are counted from the ledger and a task can never pay it twice.
 *
 * Also applies the VIP per-type multiplier (vipMultipliers): a VIP executor of a task type with a multiplier
 * of 1.5 earns +50% of the base task reward as part of the bonus.
 */
const prisma = require('../config/db');

function isVipActive(user, settings, now = new Date()) {
  if (!user || settings.vipPro?.enabled === false) return false;
  return Boolean(user.vipProUntil && new Date(user.vipProUntil) > now);
}

function vipPlanFor(settings, user) {
  const plans = Array.isArray(settings.vipPro?.plans) ? settings.vipPro.plans : [];
  if (user && user.vipPlanKey) {
    const p = plans.find((x) => x.key === user.vipPlanKey);
    if (p) return p;
  }
  return null;
}

/** Bonus before limits (BigInt). `campaign` needs type, vipPriority, perTaskReward. */
function rawBonus(settings, user, campaign, now = new Date()) {
  const rule = settings.taskBonus || {};
  const vip = isVipActive(user, settings, now);
  let bonus = 0n;
  const typeOk = Array.isArray(rule.campaignTypes) && rule.campaignTypes.includes(campaign.type);
  const scopeOk = rule.appliesTo === 'ALL_CAMPAIGNS' || Boolean(campaign.vipPriority);
  const audienceOk = rule.audience === 'ALL' || (rule.audience === 'VIP_ONLY' && vip) || (rule.audience === 'REGULAR_ONLY' && !vip);
  if (rule.enabled && typeOk && scopeOk && audienceOk) {
    if (vip) {
      const plan = rule.usePlanBonusForVip ? vipPlanFor(settings, user) : null;
      bonus = BigInt(plan ? Number(plan.bonusPerTask || 0) : Number(rule.vipPoints || 0));
    } else {
      bonus = BigInt(Number(rule.points || 0));
    }
  }
  if (vip && rule.enabled) {
    const mult = Number((rule.vipMultipliers || {})[campaign.type] || 1);
    if (mult > 1) bonus += BigInt(Math.floor(Number(campaign.perTaskReward || 0) * (mult - 1)));
  }
  return bonus > 0n ? bonus : 0n;
}

function startOfUtcDay(d) { return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())); }
function startOfUtcWeek(d) {
  const day = startOfUtcDay(d);
  const dow = (day.getUTCDay() + 6) % 7; // Monday = 0
  return new Date(day.getTime() - dow * 86400000);
}

/** Can this user receive a bonus now? { ok, reason, nextAt } — one set of queries, reused for a task list. */
async function limitState(client, userId, settings, now = new Date()) {
  const rule = settings.taskBonus || {};
  const base = { userId, kind: 'TASK_BONUS' };
  if (rule.maxTotal > 0) {
    const total = await client.pointLog.count({ where: base });
    if (total >= rule.maxTotal) return { ok: false, reason: 'MAX_TOTAL' };
  }
  if (rule.maxPerWeek > 0) {
    const week = await client.pointLog.count({ where: { ...base, createdAt: { gte: startOfUtcWeek(now) } } });
    if (week >= rule.maxPerWeek) return { ok: false, reason: 'MAX_PER_WEEK', nextAt: new Date(startOfUtcWeek(now).getTime() + 7 * 86400000) };
  }
  if (rule.maxPerDay > 0) {
    const day = await client.pointLog.count({ where: { ...base, createdAt: { gte: startOfUtcDay(now) } } });
    if (day >= rule.maxPerDay) return { ok: false, reason: 'MAX_PER_DAY', nextAt: new Date(startOfUtcDay(now).getTime() + 86400000) };
  }
  if (rule.cooldownSeconds > 0) {
    const last = await client.pointLog.findFirst({ where: base, orderBy: { createdAt: 'desc' } });
    if (last) {
      const nextAt = new Date(new Date(last.createdAt).getTime() + rule.cooldownSeconds * 1000);
      if (nextAt > now) return { ok: false, reason: 'COOLDOWN', nextAt };
    }
  }
  return { ok: true };
}

/** Bonus for one executor and one campaign, limits included (BigInt). */
async function bonusFor(client, { user, campaign, settings, now = new Date() }) {
  const raw = rawBonus(settings, user, campaign, now);
  if (raw <= 0n) return { points: 0n, reason: 'NOT_ELIGIBLE' };
  const lim = await limitState(client, user.id, settings, now);
  if (!lim.ok) return { points: 0n, reason: lim.reason, nextAt: lim.nextAt };
  return { points: raw, reason: 'OK' };
}

/** Pays the bonus for a verified task (idempotent per task). */
async function payBonus(userId, taskId, points, extra = {}) {
  if (!points || BigInt(points) <= 0n) return null;
  // eslint-disable-next-line global-require
  const { adjustPoints } = require('./points.service');
  return adjustPoints(userId, BigInt(points), 'TASK_REWARD', {
    kind: 'TASK_BONUS', refType: 'Task', refId: taskId, idempotencyKey: `task-bonus:${taskId}`,
    note: extra.note || 'Task bonus',
  });
}

module.exports = { isVipActive, vipPlanFor, rawBonus, limitState, bonusFor, payBonus, _client: () => prisma };
