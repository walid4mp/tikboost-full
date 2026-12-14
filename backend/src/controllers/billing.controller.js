/**
 * Google Play Billing endpoints (TIKBOZ v1.8). Google Play is the only payment method: the old manual transfer,
 * PayPal, Binance Pay, RedotPay, BaridiMob and USDT endpoints answer 410 PAYMENT_METHOD_REMOVED.
 */
const { AppError } = require('../utils/errors');
const { asyncHandler } = require('../utils/helpers');
const gp = require('../services/googlePlay.service');

/** GET /api/billing/google-play/config — product ids + the account id the app must pass to Google Play. */
const config = asyncHandler(async (req, res) => {
  res.json({ success: true, ...(await gp.catalog(req.user.id)) });
});

/** POST /api/billing/google-play/verify — { productId, purchaseToken, type?: inapp|subs, packageId?, offerId?, planKey?, discountRewardId? } */
const verify = asyncHandler(async (req, res) => {
  const b = req.body || {};
  const isSub = b.type === 'subs' || Boolean(b.planKey);
  const out = isSub
    ? await gp.verifySubscription({ userId: req.user.id, productId: b.productId, purchaseToken: b.purchaseToken, planKey: b.planKey || null, discountRewardId: b.discountRewardId || null })
    : await gp.verifyProductPurchase({ userId: req.user.id, productId: b.productId, purchaseToken: b.purchaseToken, packageId: b.packageId || null, offerId: b.offerId || null });
  res.status(out.status === 'GRANTED' || (isSub && out.status === 'ACTIVE' && !out.restored) ? 201 : out.status === 'PENDING' ? 202 : 200)
    .json({ success: true, type: isSub ? 'subs' : 'inapp', ...out, alreadyProcessed: out.status === 'ALREADY_PROCESSED' });
});

/** Legacy app aliases (v1.5–v1.7 builds): same verification. */
const verifyPackageLegacy = asyncHandler(async (req, res) => {
  const b = req.body || {};
  const out = await gp.verifyProductPurchase({ userId: req.user.id, productId: b.productId, purchaseToken: b.purchaseToken, packageId: b.packageId || null });
  res.status(out.status === 'GRANTED' ? 201 : out.status === 'PENDING' ? 202 : 200).json({ success: true, ...out, alreadyProcessed: out.status === 'ALREADY_PROCESSED' });
});
const verifyVipLegacy = asyncHandler(async (req, res) => {
  const b = req.body || {};
  const out = await gp.verifySubscription({ userId: req.user.id, productId: b.productId, purchaseToken: b.purchaseToken, planKey: b.planKey || null, discountRewardId: b.discountRewardId || null });
  res.status(out.status === 'PENDING' ? 202 : out.restored ? 200 : 201).json({ success: true, ...out });
});

/** POST /api/billing/google-play/restore — { purchases: [{ productId, purchaseToken, type? }] } */
const restore = asyncHandler(async (req, res) => {
  const results = await gp.restore(req.user.id, req.body && req.body.purchases);
  res.json({ success: true, results, restored: results.filter((r) => r.ok).length });
});

/** POST /api/billing/google-play/rtdn — Pub/Sub push (Real-time developer notifications). No user session. */
const rtdn = asyncHandler(async (req, res) => {
  const out = await gp.handleRtdn(req);
  res.json({ success: true, ...out });
});

/** Removed payment methods: a clear, stable answer for old app versions (no request is recorded). */
const removed = asyncHandler(async () => {
  throw new AppError('تم إيقاف طرق الدفع الأخرى. الشراء متاح عبر Google Play داخل التطبيق فقط.', 410, 'PAYMENT_METHOD_REMOVED');
});

module.exports = { config, verify, verifyPackageLegacy, verifyVipLegacy, restore, rtdn, removed };
