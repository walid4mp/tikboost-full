const { body } = require('express-validator');

const prisma = require('../config/db');
const accounts = require('../services/accounts.service');
const referralWheel = require('../services/referralWheel.service');
const { clearAuthCookies } = require('../utils/authCookies');
const { truthyIp } = require('../utils/helpers');
const { asyncHandler } = require('../utils/helpers');
const {
  USER_GENDERS,
  normalizeGender,
  normalizeCountryCode,
  isValidCountryCode,
  buildProfileStatus,
} = require('../utils/audience');

const updateProfileValidators = [
  body('name')
    .optional({ values: 'falsy' })
    .isString()
    .trim()
    .isLength({ min: 2, max: 50 })
    .withMessage('Name must be 2-50 chars'),
  body('avatarUrl')
    .optional({ values: 'falsy' })
    .isString()
    .trim()
    .isLength({ max: 500 })
    .withMessage('avatarUrl is too long'),
];

const completeProfileValidators = [
  body('gender')
    .custom((value) => USER_GENDERS.includes(String(value || '').trim().toUpperCase()))
    .withMessage('Invalid gender'),
  body('countryCode')
    .custom((value) => isValidCountryCode(value))
    .withMessage('Invalid country code'),
];

const getProfile = asyncHandler(async (req, res) => {
  const user = await prisma.user.findUnique({ where: { id: req.user.id } });
  const c = await referralWheel.userCounts(prisma, req.user.id);
  res.json({
    success: true,
    user: sanitizeUser(user),
    profileStatus: buildProfileStatus(user),
    // historical totals never decrease when invites are spent on the referral wheel
    referralStats: { totalInvites: c.qualified, invitedTotal: c.invitedTotal, pendingInvites: c.pending, consumedInvites: c.consumed, spinsCount: c.spinsCount },
  });
});

const changePasswordValidators = [
  body('currentPassword').isString().isLength({ min: 1, max: 128 }).withMessage('Current password required'),
  body('newPassword').isString().isLength({ min: 8, max: 64 }).withMessage('Password must be 8-64 chars'),
];

const changePassword = asyncHandler(async (req, res) => {
  const out = await accounts.changePassword(req.user.id, req.body.currentPassword, req.body.newPassword);
  clearAuthCookies(res);
  res.json({ success: true, message: 'تم تغيير كلمة المرور وإنهاء جميع الجلسات. سجّل الدخول من جديد.', ...out });
});

const requestDeleteAccount = asyncHandler(async (req, res) => {
  const out = await accounts.requestDeletion(req.user.id, truthyIp(req));
  res.json({ success: true, ...out });
});

const deleteAccountValidators = [
  body('code').isString().trim().isLength({ min: 6, max: 6 }).isNumeric().withMessage('Invalid code'),
  body('password').optional({ values: 'falsy' }).isString().isLength({ max: 128 }),
];

const deleteAccount = asyncHandler(async (req, res) => {
  const out = await accounts.confirmDeletion(req.user.id, { code: req.body.code, password: req.body.password });
  clearAuthCookies(res);
  res.json({ success: true, message: 'تم حذف حسابك نهائياً.', ...out });
});

const updateProfile = asyncHandler(async (req, res) => {
  const { name, avatarUrl } = req.body;
  const user = await prisma.user.update({
    where: { id: req.user.id },
    data: {
      name: name ? String(name).trim() : undefined,
      avatarUrl: avatarUrl ? String(avatarUrl).trim() : undefined,
    },
  });

  res.json({
    success: true,
    user: sanitizeUser(user),
    profileStatus: buildProfileStatus(user),
  });
});

const completeProfile = asyncHandler(async (req, res) => {
  const gender = normalizeGender(req.body.gender);
  const countryCode = normalizeCountryCode(req.body.countryCode);

  const user = await prisma.user.update({
    where: { id: req.user.id },
    data: { gender, countryCode },
  });

  res.json({
    success: true,
    message: 'Profile completed successfully',
    user: sanitizeUser(user),
    profileStatus: buildProfileStatus(user),
  });
});

const pointHistory = asyncHandler(async (req, res) => {
  // v1.6: paginated, only the fields a user should see (no admin id, no idempotency key)
  const take = Math.min(Math.max(Number(req.query.limit) || 50, 1), 100);
  const page = Math.max(Number(req.query.page) || 1, 1);
  const list = await prisma.pointLog.findMany({
    where: { userId: req.user.id },
    orderBy: { createdAt: 'desc' },
    take,
    skip: (page - 1) * take,
  });
  res.json({
    success: true,
    page,
    logs: list.map((l) => ({ id: l.id, delta: String(l.delta), balanceAfter: String(l.balanceAfter), balanceBefore: l.balanceBefore == null ? null : String(l.balanceBefore), reason: l.reason, kind: l.kind || l.reason, note: l.note, createdAt: l.createdAt })),
  });
});


const purchaseHistory = asyncHandler(async (req, res) => {
  const rows = await prisma.purchase.findMany({
    where: { userId: req.user.id },
    orderBy: { createdAt: 'desc' },
    take: 100,
    include: { package: { select: { name: true, points: true, bonusPoints: true } } },
  });
  const items = rows.map((purchase) => {
    let meta = {};
    try { meta = purchase.notes ? JSON.parse(purchase.notes) : {}; } catch (_) {}
    return {
      id: purchase.id,
      packageName: purchase.package?.name || meta.offerTitle || 'شراء نقاط',
      pointsGiven: purchase.pointsGiven.toString(),
      priceCents: purchase.priceCents,
      currency: purchase.currency,
      method: purchase.method,
      paymentMethod: meta.paymentMethod || { key: purchase.method, label: purchase.method },
      reference: purchase.reference,
      status: purchase.status,
      reason: meta.reason || null,
      hasReceipt: !!meta.receiptImageData,
      createdAt: purchase.createdAt,
      approvedAt: purchase.approvedAt,
    };
  });
  res.json({ success: true, items });
});

const getAdConfig = asyncHandler(async (req, res) => {
  const { getSettings } = require('../services/appSettings.service');
  const settings = await getSettings();
  const excluded = new Set((settings.ads?.excludedUserIds || []).map(String));
  const ads = settings.ads || {};
  const suppressed = excluded.has(String(req.user.id));
  res.json({
    success: true,
    ads: {
      ...ads,
      excludedUserIds: undefined,
    },
    adsSuppressed: suppressed,
  });
});

const activityStats = asyncHandler(async (req, res) => {
  const [completed, tasksCount, campaignsCount, refsCount] = await Promise.all([
    prisma.task.count({ where: { executorId: req.user.id, status: 'VERIFIED' } }),
    prisma.task.count({ where: { executorId: req.user.id } }),
    prisma.campaign.count({ where: { ownerId: req.user.id } }),
    require('../services/referralAdmin.service').statsFor(prisma, req.user),
  ]);
  res.json({
    success: true,
    // v1.6: the same referral number as the referrals page (real invites + admin adjustments)
    stats: { completed, tasksCount, campaignsCount, referralCount: refsCount.invitedCount, successfulReferrals: refsCount.successfulCount },
  });
});

function sanitizeUser(user) {
  if (!user) return null;
  const plain = typeof user.toJSON === 'function' ? user.toJSON() : { ...user };
  delete plain.password;
  return JSON.parse(
    JSON.stringify(plain, (_key, value) =>
      typeof value === 'bigint' ? value.toString() : value,
    ),
  );
}

module.exports = {
  updateProfileValidators,
  completeProfileValidators,
  changePasswordValidators,
  changePassword,
  requestDeleteAccount,
  deleteAccountValidators,
  deleteAccount,
  getProfile,
  updateProfile,
  completeProfile,
  pointHistory,
  activityStats,
  purchaseHistory,
  getAdConfig,
};
