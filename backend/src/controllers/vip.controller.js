const prisma = require('../config/db');
const { AppError } = require('../utils/errors');
const { asyncHandler } = require('../utils/helpers');
const { getSettings, updateSettings } = require('../services/appSettings.service');
const { notify, notifyAdmins } = require('../services/notifications.service');
const vipService = require('../services/vip.service');
const R = require('../services/wheelRewards.service');
const { assertManualPaymentAllowed, clientChannel } = require('../utils/clientChannel');

/** Active VIP discounts won on the wheels (+ the Google Play product to use for each plan, when the admin mapped one). */
async function activeDiscounts(userId, settings) {
  const now = new Date();
  const rows = await prisma.wheelReward.findMany({ where: { userId, prizeType: 'VIP_DISCOUNT', status: 'ACTIVE' }, orderBy: { createdAt: 'desc' }, take: 20 });
  const plans = (settings.vipPro?.plans || []).filter((p) => p.enabled !== false);
  return rows.filter((r) => R.effectiveStatus(r, now) === 'ACTIVE').map((r) => ({
    id: r.id, discountPct: r.discountPct, planKey: r.vipPlanKey || null, label: r.label, expiresAt: r.expiresAt ? r.expiresAt.toISOString() : null,
    plans: plans.filter((p) => !r.vipPlanKey || p.key === r.vipPlanKey).map((p) => ({
      key: p.key, priceCents: p.priceCents, discountedPriceCents: R.discountedPrice(p.priceCents, r.discountPct),
      playProductId: (p.discountProducts && p.discountProducts[String(r.discountPct)]) || null,
    })),
  }));
}

const status = asyncHandler(async (req, res) => {
  const settings = await getSettings();
  const now = new Date();
  const st = await vipService.statusFor(req.user, settings, now);
  const latest = await prisma.vipSubscription.findFirst({ where: { userId: req.user.id }, orderBy: { createdAt: 'desc' } });
  const plans = (settings.vipPro?.plans || []).filter((p) => p.enabled !== false).map((p) => ({ ...vipService.publicPlan(p), price: p.priceCents / 100 }));
  res.json({
    success: true,
    vip: st,
    discounts: await activeDiscounts(req.user.id, settings),
    // v1.5 shape kept for older app versions
    vipPro: {
      enabled: st.enabled, active: st.active, until: st.until, priceCents: settings.vipPro?.monthlyPriceCents ?? 1000, currency: settings.vipPro?.currency ?? 'USD',
      bonusPerTask: settings.taskBonus?.points ?? settings.vipPro?.bonusPerTask ?? 0, priorityBoost: settings.vipPro?.priorityBoost !== false, plans,
      manualPaymentAllowed: !settings.payments?.playBillingOnly && clientChannel(req) !== 'play',
      latestRequest: latest ? { id: latest.id, status: latest.status, planKey: latest.planKey, createdAt: latest.createdAt, expiresAt: latest.expiresAt } : null,
    },
  });
});

const subscribe = asyncHandler(async (req, res) => {
  const settings = await getSettings();
  if (settings.vipPro?.enabled === false) throw new AppError('VIP PRO غير متاح حالياً', 403);
  assertManualPaymentAllowed(req, settings, 'اشترك في VIP من خلال Google Play داخل التطبيق.');
  const planKey = String(req.body?.planKey || '');
  const plan = (settings.vipPro?.plans || []).find(p => p.key === planKey && p.enabled !== false) || {
    key: 'vip_monthly', name: 'VIP PRO', priceCents: Number(settings.vipPro?.monthlyPriceCents ?? 1000), durationDays: 30, bonusPerTask: Number(settings.vipPro?.bonusPerTask ?? 5), enabled: true,
  };
  const transactionId = String(req.body?.transactionId || req.body?.reference || '').trim().slice(0, 255);
  const receiptImageData = typeof req.body?.receiptImageData === 'string' ? req.body.receiptImageData.trim() : '';
  if (receiptImageData && receiptImageData.length > 1900000) throw new AppError('صورة الإثبات كبيرة جداً. اختر صورة أصغر.', 400);
  if (transactionId) {
    const duplicate = await prisma.vipSubscription.findFirst({
      where: { reference: transactionId, status: { in: ['PENDING', 'ACTIVE'] } },
      select: { id: true },
    });
    if (duplicate) throw new AppError('رقم المعاملة مستخدم مسبقاً.', 409);
  }
  // v1.7: a VIP discount won on a wheel lowers the price; it is reserved with the request and becomes USED on approval
  const discountRewardId = req.body?.discountRewardId ? String(req.body.discountRewardId) : null;
  const row = await prisma.$transaction(async (tx) => {
    let priceCents = Number(plan.priceCents);
    const notes = receiptImageData ? { receiptImageData } : {};
    const id = require('crypto').randomUUID();
    if (discountRewardId) {
      const reward = await R.reserveDiscountInTx(tx, { userId: req.user.id, rewardId: discountRewardId, planKey: plan.key, subscriptionId: id });
      notes.discount = { rewardId: reward.id, pct: reward.discountPct, originalPriceCents: priceCents };
      priceCents = R.discountedPrice(priceCents, reward.discountPct);
    }
    return tx.vipSubscription.create({ data: {
      id,
      userId: req.user.id,
      priceCents,
      currency: settings.vipPro?.currency || 'USD',
      method: String(req.body?.method || 'manual_transfer'),
      reference: transactionId || null,
      planKey: plan.key,
      notes: Object.keys(notes).length ? JSON.stringify(notes) : null,
    } });
  });
  await notifyAdmins('👑 طلب VIP PRO جديد', `طلب ${plan.name} من المستخدم ${req.user.email || req.user.id}.`, 'info', { event: 'VIP_SUBSCRIPTION_CREATED', subscriptionId: row.id, userId: req.user.id, planKey: plan.key });
  res.status(201).json({ success: true, subscription: { id: row.id, status: row.status, reference: row.reference, priceCents: row.priceCents, createdAt: row.createdAt }, plan, instructions: `أرسل إثبات الدفع للدعم، وسيتم تفعيل ${plan.durationDays} يوماً بعد الموافقة.` });
});

const listAdmin = asyncHandler(async (_req, res) => {
  const rows = await prisma.vipSubscription.findMany({ orderBy: { createdAt: 'desc' }, take: 100, include: { user: { select: { id: true, name: true, email: true, vipProUntil: true } } } });
  res.json({ success: true, items: rows.map((row) => {
    const { notes: _notes, ...safeRow } = row;
    return {
    ...safeRow,
    transactionId: row.reference || null,
    hasReceipt: (() => { try { return !!(row.notes && JSON.parse(row.notes).receiptImageData); } catch (_) { return false; } })(),
  };
  }) });
});

const receiptAdmin = asyncHandler(async (req, res) => {
  const row = await prisma.vipSubscription.findUnique({ where: { id: req.params.id }, select: { notes: true, reference: true } });
  if (!row) throw new AppError('VIP subscription not found', 404);
  let receipt = null;
  try { receipt = row.notes ? JSON.parse(row.notes).receiptImageData || null : null; } catch (_) {}
  if (!receipt) throw new AppError('Receipt not found', 404);
  res.json({ success: true, transactionId: row.reference, receiptImageData: receipt });
});

const actionAdmin = asyncHandler(async (req, res) => {
  const row = await prisma.vipSubscription.findUnique({ where: { id: req.params.id } });
  if (!row) throw new AppError('VIP subscription not found', 404);
  const decision = String(req.body?.decision || '').toUpperCase();
  if (!['APPROVED', 'REJECTED'].includes(decision)) throw new AppError('Invalid decision', 400);
  if (decision === 'REJECTED') {
    // only a PENDING request can be rejected (an active subscription is cancelled from "VIP subscribers")
    const moved = await prisma.vipSubscription.updateMany({ where: { id: row.id, status: 'PENDING' }, data: { status: 'REJECTED', actorId: req.user.id } });
    if (moved.count !== 1) throw new AppError('هذا الطلب تمت معالجته مسبقاً', 409, 'VIP_ALREADY_PROCESSED');
    await R.settleDiscountForSubscription(prisma, row.id, false); // a reserved wheel discount becomes usable again
    await prisma.adminLog.create({ data: { actorId: req.user.id, action: 'VIP_REQUEST_REJECT', target: row.userId, details: { subscriptionId: row.id }, ip: req.user.lastIp || '' } });
    await notify(row.userId, 'VIP PRO', 'تم رفض طلب VIP PRO. تواصل مع الدعم إذا كان هناك خطأ.', 'warning');
    return res.json({ success: true, item: await prisma.vipSubscription.findUnique({ where: { id: row.id } }) });
  }
  const out = await vipService.grant({ userId: row.userId, planKey: row.planKey || null, subscriptionId: row.id, kind: 'PAID', actor: req.user });
  await R.settleDiscountForSubscription(prisma, row.id, true); // the reserved wheel discount (if any) is now used
  const expires = out.user.vipProUntil;
  await notify(row.userId, 'تم تفعيل VIP PRO 👑', `تم تفعيل VIP PRO حتى ${new Date(expires).toISOString().slice(0, 10)}.`, 'success');
  res.json({ success: true, item: out.subscription, expiresAt: expires });
});

const grantAdmin = asyncHandler(async (req, res) => {
  const userId = String(req.body?.userId || '');
  if (!userId) throw new AppError('userId required', 400);
  const out = await vipService.grant({
    userId, planKey: req.body?.planKey || null, days: Math.max(1, Math.min(3650, Number(req.body?.durationDays || 30))),
    kind: 'ADMIN_GRANT', priceCents: Math.max(0, Number(req.body?.priceCents || 0)), currency: req.body?.currency, note: req.body?.note, actor: req.user,
  });
  const expires = out.user.vipProUntil;
  await notify(userId, '👑 تم منحك VIP PRO', `تم تفعيل VIP PRO حتى ${new Date(expires).toISOString().slice(0, 10)}.`, 'success', { event: 'VIP_GRANTED' });
  res.status(201).json({ success: true, item: out.subscription, user: { id: out.user.id, name: out.user.name, email: out.user.email, vipProUntil: expires }, expiresAt: expires });
});

const savePlans = asyncHandler(async (req, res) => {
  const plans = Array.isArray(req.body?.plans) ? req.body.plans : [];
  if (!plans.length) throw new AppError('أضف باقة VIP واحدة على الأقل.', 400);
  const settings = await updateSettings({ vipPro: { plans } });
  res.json({ success:true, plans:settings.vipPro.plans });
});

/** POST /api/vip/rewards/claim { kind: DAILY | LOGIN } — VIP daily / login reward (once per day each). */
const claimReward = asyncHandler(async (req, res) => {
  const r = await vipService.claimReward(req.user, req.body?.kind);
  res.json({ success: true, ...r });
});

module.exports = { status, subscribe, listAdmin, receiptAdmin, actionAdmin, grantAdmin, savePlans, claimReward };
