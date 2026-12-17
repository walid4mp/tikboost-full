/**
 * VIP (v2.0): a FREE status — won on the wheels or granted by the TIKBOZ team. There are no prices, no purchases,
 * no subscriptions to pay and no discounts. Old subscription rows stay in the database as history only.
 */
const { AppError } = require('../utils/errors');
const { asyncHandler } = require('../utils/helpers');
const { getSettings, updateSettings } = require('../services/appSettings.service');
const { notify } = require('../services/notifications.service');
const vipService = require('../services/vip.service');

const status = asyncHandler(async (req, res) => {
  const settings = await getSettings();
  const st = await vipService.statusFor(req.user, settings, new Date());
  const plans = (settings.vipPro?.plans || []).filter((p) => p.enabled !== false).map((p) => vipService.publicPlan(p));
  res.json({
    success: true,
    vip: st,
    // v1.5 shape kept for older app versions (nothing to buy any more)
    vipPro: {
      enabled: st.enabled, active: st.active, until: st.until,
      bonusPerTask: settings.taskBonus?.points ?? settings.vipPro?.bonusPerTask ?? 0, priorityBoost: settings.vipPro?.priorityBoost !== false, plans,
      purchasable: false,
    },
  });
});

/** POST /api/admin/vip/grant — the team grants VIP for free (compensation, contest, gift). */
const grantAdmin = asyncHandler(async (req, res) => {
  const userId = String(req.body?.userId || '');
  if (!userId) throw new AppError('userId required', 400);
  const out = await vipService.grant({
    userId, planKey: req.body?.planKey || null, days: Math.max(1, Math.min(3650, Number(req.body?.durationDays || 30))),
    kind: 'ADMIN_GRANT', note: req.body?.note, actor: req.user,
  });
  const expires = out.user.vipProUntil;
  await notify(userId, '👑 تم منحك VIP', `تم تفعيل VIP مجاناً حتى ${new Date(expires).toISOString().slice(0, 10)}.`, 'success', { event: 'VIP_GRANTED' });
  res.status(201).json({ success: true, item: out.subscription, user: { id: out.user.id, name: out.user.name, email: out.user.email, vipProUntil: expires }, expiresAt: expires });
});

/** PUT /api/admin/vip/plans — VIP levels (name, duration, perks). No price: VIP cannot be bought. */
const savePlans = asyncHandler(async (req, res) => {
  const plans = Array.isArray(req.body?.plans) ? req.body.plans : [];
  if (!plans.length) throw new AppError('أضف مستوى VIP واحداً على الأقل.', 400);
  const settings = await updateSettings({ vipPro: { plans } });
  res.json({ success: true, plans: settings.vipPro.plans });
});

/** POST /api/vip/rewards/claim { kind: DAILY | LOGIN } — VIP daily / login reward (once per day each). */
const claimReward = asyncHandler(async (req, res) => {
  const r = await vipService.claimReward(req.user, req.body?.kind);
  res.json({ success: true, ...r });
});

module.exports = { status, grantAdmin, savePlans, claimReward };
