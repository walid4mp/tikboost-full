const prisma = require('../config/db');
const mailer = require('../services/mailer.service');
const env = require('../config/env');
const { AppError } = require('../utils/errors');
const { adjustPoints } = require('../services/points.service');
const { notify } = require('../services/notifications.service');
const { paginate, asyncHandler, randomCode } = require('../utils/helpers');
const { getSettings, updateSettings } = require('../services/appSettings.service');
const { purchaseReceipt } = require('./purchase.controller');

async function logAdmin(actor, action, target, details) {
  await prisma.adminLog.create({
    data: { actorId: actor.id, action, target, details, ip: actor.lastIp || '' },
  });
}

/* ------------------------------------------------------------------ v1.6 staff protection */
const STAFF = ['ADMIN', 'SUPER_ADMIN', 'MODERATOR', 'FINANCE'];

/**
 * Who may act on whom:
 *  - nobody acts on his own account from the panel (role, status, deletion);
 *  - only a SUPER_ADMIN acts on a staff account; the primary super admin (SEED_ADMIN_EMAIL) is untouchable.
 */
async function guardTarget(actor, targetId, { allowSelf = false } = {}) {
  const target = await prisma.user.findUnique({ where: { id: targetId } });
  if (!target) throw new AppError('المستخدم غير موجود', 404, 'USER_NOT_FOUND');
  if (!allowSelf && target.id === actor.id) throw new AppError('لا يمكنك تنفيذ هذا الإجراء على حسابك', 403, 'SELF_ACTION_FORBIDDEN');
  if (STAFF.includes(target.role)) {
    if (actor.role !== 'SUPER_ADMIN') throw new AppError('حسابات الإدارة يديرها المشرف العام فقط', 403, 'STAFF_TARGET_FORBIDDEN');
    if (isProtectedAdminEmail(target.email) && target.id !== actor.id) throw new AppError('المشرف العام الأساسي محمي', 403, 'PROTECTED_ADMIN');
  }
  return target;
}

async function revokeSessions(tx, userId) {
  await tx.user.update({ where: { id: userId }, data: { sessionVersion: { increment: 1 } } });
  await tx.refreshToken.updateMany({ where: { userId }, data: { revoked: true } });
}

const listUsers = asyncHandler(async (req, res) => {
  const { q, role, status } = req.query;
  const { skip, take, page, limit } = paginate(req.query.page, req.query.limit);
  const where = {};
  if (q) {
    where.OR = [
      { email: { contains: q, mode: 'insensitive' } },
      { name: { contains: q, mode: 'insensitive' } },
      { id: { contains: q } },
      { referralCode: { contains: q, mode: 'insensitive' } },
    ];
  }
  if (role) where.role = role;
  if (status) where.status = status;

  const [items, total] = await Promise.all([
    prisma.user.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip,
      take,
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        status: true,
        points: true,
        createdAt: true,
        freezeUntil: true,
        referralCode: true,
        lastLoginAt: true,
        avatarUrl: true,
        gender: true,
        countryCode: true,
        emailVerified: true,
        vipProUntil: true,
        vipPlanKey: true,
      },
    }),
    prisma.user.count({ where }),
  ]);

  res.json({
    success: true,
    items: items.map((user) => ({ ...user, points: user.points.toString() })),
    total,
    page,
    limit,
  });
});

const userDetail = asyncHandler(async (req, res) => {
  const user = await prisma.user.findUnique({ where: { id: req.params.id } });
  if (!user) throw new AppError('Not found', 404);
  const logs = await prisma.pointLog.findMany({
    where: { userId: user.id },
    orderBy: { createdAt: 'desc' },
    take: 50,
  });
  res.json({
    success: true,
    user: {
      ...user,
      password: undefined,
      points: user.points.toString(),
      totalEarned: user.totalEarned.toString(),
      totalSpent: user.totalSpent.toString(),
    },
    logs: logs.map((log) => ({
      ...log,
      delta: log.delta.toString(),
      balanceAfter: log.balanceAfter.toString(),
    })),
  });
});

const updateUser = asyncHandler(async (req, res) => {
  const target = await guardTarget(req.user, req.params.id);
  const data = {};
  const { name, status, banReason, avatarUrl } = req.body;
  // roles are changed ONLY through PUT /users/:id/role (Super Admin rules + re-authentication)
  if (req.body.role !== undefined && req.body.role !== target.role) throw new AppError('غيّر الدور من إدارة الأدوار', 400, 'ROLE_CHANGE_NOT_HERE');
  if (name !== undefined) data.name = String(name).trim().slice(0, 100);
  if (status) {
    if (!['ACTIVE', 'FROZEN', 'BANNED'].includes(status)) throw new AppError('حالة غير صالحة', 400, 'BAD_STATUS');
    data.status = status;
  }
  if (banReason !== undefined) data.banReason = banReason ? String(banReason).slice(0, 300) : null;
  if (avatarUrl !== undefined) data.avatarUrl = avatarUrl;
  if (status === 'FROZEN') data.freezeUntil = new Date(Date.now() + env.FREEZE_DURATION_MIN * 60 * 1000);
  if (status === 'ACTIVE') data.freezeUntil = null;
  const user = await prisma.user.update({ where: { id: target.id }, data });
  await logAdmin(req.user, 'USER_UPDATE', user.id, { data });
  res.json({ success: true, user: { ...user, password: undefined, adminPermissions: undefined, points: user.points.toString() } });
});

const deleteUser = asyncHandler(async (req, res) => {
  // v1.6: permanent deletion = the same anonymisation as the owner's own deletion (ledger, purchases and
  // audit rows stay). Super Admin only, typed confirmation, never on a staff account.
  if (req.user.role !== 'SUPER_ADMIN') throw new AppError('الحذف النهائي متاح للمشرف العام فقط', 403, 'SUPER_ADMIN_REQUIRED');
  if (String((req.body && req.body.confirm) || req.query.confirm || '') !== 'DELETE') throw new AppError('اكتب DELETE لتأكيد الحذف النهائي', 400, 'DELETE_CONFIRM_REQUIRED');
  const target = await guardTarget(req.user, req.params.id);
  if (STAFF.includes(target.role)) throw new AppError('اسحب صلاحيات الإدارة أولاً', 400, 'STAFF_ACCOUNT');
  await require('../services/accounts.service').anonymise(target.id, `Account deleted by admin ${req.user.id}`);
  await logAdmin(req.user, 'USER_DELETE', target.id, { anonymised: true });
  res.json({ success: true });
});

const freezeUser = asyncHandler(async (req, res) => {
  const target = await guardTarget(req.user, req.params.id);
  const until = new Date(Date.now() + env.FREEZE_DURATION_MIN * 60 * 1000);
  const user = await prisma.user.update({ where: { id: target.id }, data: { status: 'FROZEN', freezeUntil: until } });
  await notify(user.id, 'تم تجميد حسابك ❄️', `تم تجميد الحساب مؤقتاً حتى ${until.toLocaleString()}`, 'warning');
  await logAdmin(req.user, 'USER_FREEZE', user.id, { until });
  res.json({ success: true });
});

const unfreezeUser = asyncHandler(async (req, res) => {
  const target = await guardTarget(req.user, req.params.id);
  const user = await prisma.user.update({ where: { id: target.id }, data: { status: 'ACTIVE', freezeUntil: null } });
  await notify(user.id, 'تم فك تجميد حسابك ✅', 'يمكنك استخدام التطبيق بشكل طبيعي الآن.', 'success');
  await logAdmin(req.user, 'USER_UNFREEZE', user.id, null);
  res.json({ success: true });
});

const banUser = asyncHandler(async (req, res) => {
  const target = await guardTarget(req.user, req.params.id);
  const { reason } = req.body;
  const user = await prisma.$transaction(async (tx) => {
    const u = await tx.user.update({ where: { id: target.id }, data: { status: 'BANNED', banReason: reason || 'Violation', freezeUntil: null } });
    await revokeSessions(tx, target.id); // a banned account is signed out everywhere at once
    return u;
  });
  await notify(user.id, 'تم حظر حسابك ⛔', `السبب: ${reason || 'مخالفة الشروط'}`, 'warning');
  await logAdmin(req.user, 'USER_BAN', user.id, { reason });
  res.json({ success: true });
});

const grantPoints = asyncHandler(async (req, res) => {
  // v1.5 endpoint kept for compatibility; it now goes through the v1.6 points engine (atomic, audited ledger).
  const pointsAdmin = require('../services/pointsAdmin.service');
  let value;
  try { value = BigInt(String(req.body.amount ?? '').trim()); } catch (_) { throw new AppError('يجب أن تكون النقاط رقماً صحيحاً', 400); }
  if (value === 0n) throw new AppError('Amount required', 400);
  const r = await pointsAdmin.adjustUser({
    userId: req.params.id,
    type: value > 0n ? 'GRANT' : 'DEDUCT',
    amount: (value > 0n ? value : -value).toString(),
    reason: String(req.body.reason || req.body.note || '').trim() || 'تعديل إداري',
    idempotencyKey: req.body.idempotencyKey || `legacy-${crypto.randomUUID()}`,
    actor: req.user,
  });
  if (!r.duplicate) {
    await notify(req.params.id, value > 0n ? '🎁 هدية من الإدارة' : '⚙️ تعديل رصيد', value > 0n ? `تم إضافة ${value} نقطة إلى حسابك` : `تم خصم ${-value} نقطة من حسابك`, 'reward');
  }
  res.json({ success: true, points: r.balance, balance: r.balance, duplicate: r.duplicate });
});

const updateRole = asyncHandler(async (req, res) => {
  const role = String(req.body.role || '');
  if (!['USER', 'ADMIN', 'SUPER_ADMIN', 'MODERATOR', 'FINANCE'].includes(role)) throw new AppError('Invalid role', 400);
  // v1.6: only a Super Admin changes roles; nobody changes his own role; SUPER_ADMIN needs re-authentication
  if (req.user.role !== 'SUPER_ADMIN') throw new AppError('تغيير الأدوار متاح للمشرف العام فقط', 403, 'SUPER_ADMIN_REQUIRED');
  const target = await guardTarget(req.user, req.params.id);
  if (target.deletedAt || target.status === 'BANNED') throw new AppError('لا يمكن منح دور لحساب محذوف أو محظور', 400, 'TARGET_NOT_ACTIVE');
  if (role === 'SUPER_ADMIN') {
    const pw = String(req.body.confirmPassword || '');
    const me = await prisma.user.findUnique({ where: { id: req.user.id }, select: { password: true } });
    if (!pw || !me || !(await bcrypt.compare(pw, me.password))) throw new AppError('أكد كلمة مرورك لمنح صلاحية المشرف العام', 401, 'REAUTH_REQUIRED');
    if (!target.emailVerified) throw new AppError('لا يمكن منح المشرف العام لبريد غير مؤكد', 400, 'EMAIL_NOT_VERIFIED');
  }
  if (target.role === 'SUPER_ADMIN' && role !== 'SUPER_ADMIN') {
    const supers = await prisma.user.count({ where: { role: 'SUPER_ADMIN', status: 'ACTIVE', deletedAt: null } });
    if (supers <= 1) throw new AppError('لا يمكن إزالة آخر مشرف عام', 400, 'LAST_SUPER_ADMIN');
  }
  const user = await prisma.$transaction(async (tx) => {
    const u = await tx.user.update({ where: { id: target.id }, data: { role, ...(role === 'USER' ? { adminPermissions: null } : {}) } });
    await revokeSessions(tx, target.id); // the new role applies on a fresh sign-in
    return u;
  });
  await logAdmin(req.user, 'USER_ROLE', user.id, { from: target.role, to: role });
  res.json({ success: true, user: { ...user, password: undefined, adminPermissions: undefined, points: user.points.toString() } });
});

const listCampaigns = asyncHandler(async (req, res) => {
  const { skip, take } = paginate(req.query.page, req.query.limit);
  const items = await prisma.campaign.findMany({
    orderBy: { createdAt: 'desc' },
    skip,
    take,
    include: { owner: { select: { id: true, name: true, email: true } } },
  });
  res.json({
    success: true,
    items: items.map((campaign) => ({
      ...campaign,
      pointsCost: campaign.pointsCost.toString(),
      perTaskReward: campaign.perTaskReward.toString(),
      targetGender: campaign.targetGender,
      targetCountry: campaign.targetCountry,
    })),
  });
});

const campaignAction = asyncHandler(async (req, res) => {
  const { action } = req.body;
  const map = { pause: 'PAUSED', resume: 'ACTIVE', cancel: 'CANCELLED', complete: 'COMPLETED' };
  if (!map[action]) throw new AppError('Invalid action', 400);
  const campaign = await prisma.campaign.update({
    where: { id: req.params.id },
    data: {
      status: map[action],
      pausedAt: action === 'pause' ? new Date() : action === 'resume' ? null : undefined,
    },
  });
  await logAdmin(req.user, `CAMPAIGN_${action.toUpperCase()}`, campaign.id, null);
  res.json({ success: true, campaign });
});

const listPurchases = asyncHandler(async (req, res) => {
  const { skip, take } = paginate(req.query.page, req.query.limit);
  const where = {};
  if (req.query.status) where.status = req.query.status;
  const items = await prisma.purchase.findMany({
    where,
    orderBy: { createdAt: 'desc' },
    skip,
    take,
    include: { user: { select: { id: true, name: true, email: true } }, package: true },
  });
  res.json({
    success: true,
    items: items.map((purchase) => {
      const { notes: _notes, ...safePurchase } = purchase;
      return {
      ...safePurchase,
      pointsGiven: purchase.pointsGiven.toString(),
      package: purchase.package
        ? {
            ...purchase.package,
            points: purchase.package.points.toString(),
            bonusPoints: purchase.package.bonusPoints.toString(),
          }
        : null,
      transactionId: purchase.reference || null,
      paymentMethod: (() => {
        try {
          const meta = purchase.notes ? JSON.parse(purchase.notes) : {};
          return meta.paymentMethod || { key: purchase.method, label: purchase.method };
        } catch (_) { return { key: purchase.method, label: purchase.method }; }
      })(),
      offerTitle: (() => {
        try { return purchase.notes ? (JSON.parse(purchase.notes).offerTitle || null) : null; } catch (_) { return null; }
      })(),
      hasReceipt: (() => {
        try { return !!(purchase.notes && JSON.parse(purchase.notes).receiptImageData); } catch (_) { return false; }
      })(),
    };
    }),
  });
});

const approvePurchase = asyncHandler(async (req, res) => {
  // v1.6: conditional PENDING/REJECTED -> APPROVED + points in ONE transaction (a double click cannot pay twice)
  const payments = require('../services/payments.service');
  const r = await payments.approve(req.params.id, { actor: req.user, allowFromRejected: true, note: 'Package purchase (manual approval)' });
  if (r.credited) await notify(r.purchase.userId, '✅ تم اعتماد الشراء', `تم إضافة ${r.purchase.pointsGiven} نقطة إلى حسابك`, 'success');
  res.json({ success: true, alreadyProcessed: Boolean(r.alreadyProcessed) });
});

const rejectPurchase = asyncHandler(async (req, res) => {
  // only a PENDING request can be rejected; a paid one goes through the refund flow (points are taken back)
  const payments = require('../services/payments.service');
  const reason = String((req.body && req.body.reason) || 'Rejected').slice(0, 300);
  const purchase = await payments.close(req.params.id, 'REJECTED', { actor: req.user, reason });
  await notify(purchase.userId, '❌ تم رفض الشراء', reason || 'تواصل مع الدعم', 'warning');
  res.json({ success: true });
});

const listReports = asyncHandler(async (req, res) => {
  const { skip, take } = paginate(req.query.page, req.query.limit);
  const where = {};
  if (req.query.status) where.status = req.query.status;
  const items = await prisma.report.findMany({
    where,
    orderBy: { createdAt: 'desc' },
    skip,
    take,
    include: {
      reporter: { select: { id: true, name: true, email: true } },
      reported: { select: { id: true, name: true, email: true } },
    },
  });
  res.json({ success: true, items: items.map(({ encryptedCode, ...item }) => ({ ...item, hasCode: !!encryptedCode })) });
});

const resolveReport = asyncHandler(async (req, res) => {
  const { decision } = req.body;
  if (!['REVIEWED', 'DISMISSED'].includes(decision)) throw new AppError('Invalid decision', 400);
  const report = await prisma.report.update({
    where: { id: req.params.id },
    data: { status: decision, resolvedById: req.user.id, resolvedAt: new Date() },
  });
  await logAdmin(req.user, `REPORT_${decision}`, report.id, null);
  res.json({ success: true });
});

const crypto = require('crypto');

function adminResetOtpKey() {
  const configured = env.RESET_OTP_ENCRYPTION_KEY || env.JWT_ACCESS_SECRET;
  return crypto.createHash('sha256').update(String(configured)).digest();
}

function decryptAdminOtp(payload) {
  const [ivRaw, tagRaw, dataRaw] = String(payload || '').split('.');
  if (!ivRaw || !tagRaw || !dataRaw) throw new Error('Invalid encrypted OTP');
  const decipher = crypto.createDecipheriv('aes-256-gcm', adminResetOtpKey(), Buffer.from(ivRaw, 'base64url'));
  decipher.setAuthTag(Buffer.from(tagRaw, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(dataRaw, 'base64url')), decipher.final()]).toString('utf8');
}

const listPasswordResetRequests = asyncHandler(async (req, res) => {
  // v1.6: pending (still valid) requests by default; the code itself is NEVER listed. The e-mail delivery
  // status is shown; the provider's failure reason only to admins with the 'email' permission.
  const { hasAdminPermission } = require('../middleware/adminPermissions');
  const emailLog = require('../services/emailLog.service');
  const status = String(req.query.status || 'PENDING').toUpperCase();
  const where = {};
  if (status === 'PENDING') { where.status = 'PENDING'; where.expiresAt = { gt: new Date() }; }
  else if (['USED', 'LOCKED', 'EXPIRED'].includes(status)) where.status = status;
  const rows = await prisma.passwordResetToken.findMany({
    where, orderBy: { createdAt: 'desc' }, take: 100,
    select: { id: true, userId: true, expiresAt: true, usedAt: true, attempts: true, status: true, requestIp: true, revealedAt: true, createdAt: true, encryptedCode: true, user: { select: { id: true, email: true, name: true } } },
  });
  const mails = await emailLog.latestFor('PasswordResetToken', rows.map((r) => r.id));
  const canSeeReason = hasAdminPermission(req.user, 'email');
  const canReveal = hasAdminPermission(req.user, 'password_reset_reveal');
  const items = rows.map(({ encryptedCode, ...r }) => {
    const m = mails.get(r.id);
    return {
      ...r,
      hasBackupCode: Boolean(encryptedCode),
      canReveal: canReveal && r.status === 'PENDING' && new Date(r.expiresAt) > new Date(),
      email: m ? { status: m.status, at: m.createdAt, provider: m.provider, to: m.toMasked, errorCode: canSeeReason ? m.errorCode : (m.status === 'SENT' ? null : 'HIDDEN'), errorMessage: canSeeReason ? m.errorMessage : null } : { status: 'UNKNOWN' },
    };
  });
  res.json({ success: true, items, canReveal });
});

const revealPasswordResetCode = asyncHandler(async (req, res) => {
  // route guard: 'password_reset_reveal' permission (Super Admin always). Every reveal is audited.
  const reason = String((req.body && req.body.reason) || '').trim();
  if (reason.length < 3) throw new AppError('اكتب سبب كشف الرمز (مثلاً: البريد لا يصل، تم التحقق من هوية المستخدم)', 400, 'REVEAL_REASON_REQUIRED');
  const record = await prisma.passwordResetToken.findUnique({
    where: { id: req.params.id },
    select: { id: true, status: true, expiresAt: true, encryptedCode: true, userId: true },
  });
  if (!record) throw new AppError('Reset request not found', 404);
  if (record.status !== 'PENDING' || record.expiresAt <= new Date()) {
    throw new AppError('هذا الطلب لم يعد صالحًا.', 400, 'RESET_REQUEST_INVALID');
  }
  if (!record.encryptedCode) throw new AppError('لا يوجد رمز محفوظ لهذا الطلب.', 400, 'RESET_CODE_UNAVAILABLE');
  let code;
  try {
    code = decryptAdminOtp(record.encryptedCode);
  } catch {
    throw new AppError('تعذر فك رمز الاستعادة.', 500, 'RESET_CODE_DECRYPT_FAILED');
  }
  await prisma.passwordResetToken.update({ where: { id: record.id }, data: { revealedAt: new Date() } });
  await logAdmin(req.user, 'PASSWORD_RESET_CODE_REVEAL', record.id, { userId: record.userId, revealed: true, reason });
  res.set('Cache-Control', 'no-store');
  res.json({ success: true, code, expiresAt: record.expiresAt });
});


const regeneratePasswordResetCode = asyncHandler(async (req, res) => {
  // v1.6: a new code is e-mailed to the user automatically. The code is returned to the admin only when he
  // holds 'password_reset_reveal' AND asked for it (deliver: 'reveal'); both cases are audited.
  const { hasAdminPermission } = require('../middleware/adminPermissions');
  const record = await prisma.passwordResetToken.findUnique({
    where: { id: req.params.id },
    select: { id: true, userId: true, status: true, user: { select: { id: true, email: true, name: true, deletedAt: true } } },
  });
  if (!record || !record.user || record.user.deletedAt) throw new AppError('Reset request not found', 404);
  const wantsReveal = String((req.body && req.body.deliver) || 'email') === 'reveal';
  if (wantsReveal && !hasAdminPermission(req.user, 'password_reset_reveal')) throw new AppError('Missing admin permission: password_reset_reveal', 403, 'ADMIN_PERMISSION_DENIED');

  const now = new Date();
  const rawCode = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  const ttlMin = Math.max(10, Math.min(Number(env.PASSWORD_RESET_TTL_MIN) || 10, 15));
  const tokenHash = crypto.createHmac('sha256', adminResetOtpKey()).update(`${record.userId}:${rawCode}`).digest('hex');
  const encryptedCode = (() => {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', adminResetOtpKey(), iv);
    const ciphertext = Buffer.concat([cipher.update(rawCode, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `${iv.toString('base64url')}.${tag.toString('base64url')}.${ciphertext.toString('base64url')}`;
  })();
  await prisma.passwordResetToken.updateMany({ where: { userId: record.userId, status: 'PENDING' }, data: { status: 'EXPIRED', usedAt: now } });
  const fresh = await prisma.passwordResetToken.create({
    data: { userId: record.userId, tokenHash, encryptedCode, expiresAt: new Date(Date.now() + ttlMin * 60 * 1000), attempts: 0, status: 'PENDING', requestIp: req.ip || null },
  });
  let delivered = false;
  let emailError = null;
  try {
    await mailer.sendPasswordResetCode(record.user.email, rawCode, ttlMin, { userId: record.userId, refType: 'PasswordResetToken', refId: fresh.id });
    delivered = true;
  } catch (err) {
    emailError = err.emailErrorCode || err.code || 'SEND_FAILED';
  }
  await logAdmin(req.user, 'PASSWORD_RESET_CODE_REGENERATE', fresh.id, { userId: record.userId, delivered, emailError, revealed: wantsReveal });
  res.set('Cache-Control', 'no-store');
  res.json({ success: true, id: fresh.id, delivered, emailError, expiresAt: fresh.expiresAt, user: { id: record.user.id, email: record.user.email, name: record.user.name }, ...(wantsReveal ? { code: rawCode } : {}) });
});

const cancelPasswordResetRequest = asyncHandler(async (req, res) => {
  const record = await prisma.passwordResetToken.findUnique({ where: { id: req.params.id } });
  if (!record) throw new AppError('Reset request not found', 404);
  if (record.status === 'PENDING') {
    await prisma.passwordResetToken.update({
      where: { id: record.id },
      data: { status: 'EXPIRED', usedAt: new Date() },
    });
  }
  await logAdmin(req.user, 'PASSWORD_RESET_CANCEL', record.id, { userId: record.userId });
  res.json({ success: true });
});

const getRewardSettings = asyncHandler(async (_req, res) => {
  const settings = await getSettings();
  res.json({ success: true, settings });
});

const updateRewardSettings = asyncHandler(async (req, res) => {
  const body = req.body || {};
  const patch = { ...body };
  if (body.notifications?.reviewRewardPoints !== undefined || body.notifications?.reviewUrl !== undefined) {
    const current = await getSettings();
    const items = Array.isArray(current.dailyTasks?.items) ? current.dailyTasks.items.map((item) =>
      item.key === 'review_app' ? { ...item, rewardPoints: Number(body.notifications?.reviewRewardPoints ?? item.rewardPoints), url: body.notifications?.reviewUrl ?? item.url ?? '' } : item
    ) : [];
    patch.dailyTasks = { items };
  }
  const settings = await updateSettings(patch);
  await logAdmin(req.user, 'SETTINGS_REWARDS_UPDATE', null, { patch });
  res.json({ success: true, settings });
});

const getAdSettings = asyncHandler(async (_req, res) => {
  const settings = await getSettings();
  res.json({ success: true, ads: settings.ads, settings });
});

const updateAdSettings = asyncHandler(async (req, res) => {
  const patch = { ads: req.body?.ads || req.body || {} };
  const settings = await updateSettings(patch);
  await logAdmin(req.user, 'SETTINGS_ADS_UPDATE', null, { patch });
  res.json({ success: true, ads: settings.ads, settings });
});

const getAppSettings = asyncHandler(async (_req, res) => {
  const settings = await getSettings();
  res.json({ success: true, app: settings.app, settings });
});

const updateAppSettings = asyncHandler(async (req, res) => {
  const patch = { app: req.body?.app || req.body || {} };
  const settings = await updateSettings(patch);
  await logAdmin(req.user, 'SETTINGS_APP_UPDATE', null, { patch });
  res.json({ success: true, app: settings.app, settings });
});

const getPricingSettings = asyncHandler(async (_req, res) => {
  const settings = await getSettings();
  res.json({
    success: true,
    campaignPricing: settings.campaignPricing,
    campaignRewards: settings.campaignRewards,
    campaignRules: settings.campaignRules,
    settings,
  });
});

const updatePricingSettings = asyncHandler(async (req, res) => {
  const body = req.body || {};
  const patch = {
    campaignPricing: body.campaignPricing || body || {},
    campaignRewards: body.campaignRewards || {},
    campaignRules: body.campaignRules || {},
  };
  const settings = await updateSettings(patch);
  await logAdmin(req.user, 'SETTINGS_PRICING_UPDATE', null, { patch });
  res.json({
    success: true,
    campaignPricing: settings.campaignPricing,
    campaignRewards: settings.campaignRewards,
    campaignRules: settings.campaignRules,
    settings,
  });
});

const getPaymentSettings = asyncHandler(async (_req, res) => {
  const settings = await getSettings();
  res.json({ success: true, payments: settings.payments, settings });
});

const updatePaymentSettings = asyncHandler(async (req, res) => {
  const patch = { payments: req.body?.payments || req.body || {} };
  const settings = await updateSettings(patch);
  await logAdmin(req.user, 'SETTINGS_PAYMENTS_UPDATE', null, { patch });
  res.json({ success: true, payments: settings.payments, settings });
});

const listWheelPrizes = asyncHandler(async (_req, res) => {
  const items = await prisma.wheelPrize.findMany({ orderBy: { sortOrder: 'asc' } });
  const active = items.filter((i) => i.isActive);
  const pct = require('../services/wheelEngine').chancePcts(active);
  const chanceById = new Map(active.map((a, i) => [a.id, pct[i]]));
  res.json({ success: true, items: items.map((item) => ({ ...item, points: item.points.toString(), chancePct: chanceById.get(item.id) ?? 0 })) });
});

const updateWheelPrize = asyncHandler(async (req, res) => {
  const data = {};
  if (req.body.label !== undefined) data.label = String(req.body.label).trim();
  if (req.body.points !== undefined) data.points = BigInt(req.body.points);
  if (req.body.weight !== undefined) data.weight = parseInt(req.body.weight, 10);
  if (req.body.color !== undefined) data.color = String(req.body.color).trim();
  if (req.body.isActive !== undefined) data.isActive = !!req.body.isActive;
  if (req.body.sortOrder !== undefined) data.sortOrder = parseInt(req.body.sortOrder, 10);
  if (req.body.type !== undefined) { const t = String(req.body.type).toUpperCase(); if (!['POINTS', 'GIFT', 'NOTHING'].includes(t)) throw new AppError('نوع الجائزة غير صالح.', 400); data.type = t; }
  if (req.body.giftText !== undefined) data.giftText = String(req.body.giftText || '').trim().slice(0, 200) || null;
  if (data.weight !== undefined && !(data.weight >= 0 && data.weight <= 100000)) throw new AppError('الوزن غير صالح.', 400);
  assertInAppGift(data.giftText, data.type === 'GIFT' ? data.label : null);

  const prize = await prisma.wheelPrize.update({ where: { id: req.params.id }, data });
  await logAdmin(req.user, 'WHEEL_PRIZE_UPDATE', prize.id, { data });
  res.json({ success: true, prize: { ...prize, points: prize.points.toString() } });
});

/** v1.10: a gift on the wheel must be an in-app benefit (never cash, a gift card or crypto). */
function assertInAppGift(...texts) {
  const term = require('../services/wheelEngine').cashLikePrizeTerm(...texts);
  if (term) throw new AppError(`الهدية يجب أن تكون ميزة داخل التطبيق فقط؛ لا يُسمح بجوائز نقدية أو بطاقات هدايا أو عملات (${term}).`, 400, 'PRIZE_CASH_NOT_ALLOWED');
}

const createWheelPrize = asyncHandler(async (req, res) => {
  const label = String(req.body.label || '').trim();
  if (!label) throw new AppError('اسم الجائزة مطلوب.', 400);
  const points = BigInt(Math.max(0, parseInt(req.body.points, 10) || 0));
  const wIn = parseInt(req.body.weight, 10); const weight = Number.isFinite(wIn) ? wIn : 10;   // same range as the update endpoint (a silent clamp to 1000 made the stated chance wrong)
  if (!(weight >= 0 && weight <= 100000)) throw new AppError('الوزن غير صالح.', 400);
  const color = /^#[0-9a-fA-F]{6}$/.test(String(req.body.color || '')) ? String(req.body.color) : '#ff3b5c';
  const last = await prisma.wheelPrize.findFirst({ orderBy: { sortOrder: 'desc' } });
  const type = ['POINTS', 'GIFT', 'NOTHING'].includes(String(req.body.type || '').toUpperCase()) ? String(req.body.type).toUpperCase() : 'POINTS';
  const giftText = String(req.body.giftText || '').trim().slice(0, 200) || null;
  assertInAppGift(giftText, type === 'GIFT' ? label : null);
  const prize = await prisma.wheelPrize.create({ data: { label, points, weight, color, type, giftText, isActive: req.body.isActive !== false, sortOrder: (last?.sortOrder ?? 0) + 1 } });
  await logAdmin(req.user, 'WHEEL_PRIZE_CREATE', prize.id, { label });
  res.json({ success: true, prize: { ...prize, points: prize.points.toString() } });
});

const deleteWheelPrize = asyncHandler(async (req, res) => {
  const used = await prisma.spinLog.count({ where: { prizeId: req.params.id } });
  if (used > 0) {
    await prisma.wheelPrize.update({ where: { id: req.params.id }, data: { isActive: false } });
  } else {
    await prisma.wheelPrize.delete({ where: { id: req.params.id } });
  }
  await logAdmin(req.user, 'WHEEL_PRIZE_DELETE', req.params.id, { softDeleted: used > 0 });
  res.json({ success: true, softDeleted: used > 0 });
});

const parseAdminDate = (value, fallback) => {
  if (!value) return fallback;
  const d = new Date(String(value));
  return Number.isNaN(d.getTime()) ? fallback : d;
};

const stats = asyncHandler(async (req, res) => {
  const now = new Date();
  const defaultFrom = new Date(now.getTime() - 30 * 86400000);
  const from = parseAdminDate(req.query.from, defaultFrom);
  const to = parseAdminDate(req.query.to, now);
  if (from > to) throw new AppError('الفترة الزمنية غير صحيحة.', 400);

  const activeSince = new Date(to.getTime() - 24 * 60 * 60 * 1000);
  const active7 = new Date(to.getTime() - 7 * 86400000);
  const active30 = new Date(to.getTime() - 30 * 86400000);

  const [users, campaigns, completedCampaigns, pendingPurchases, approvedPurchases, rejectedPurchases, tasksDone, totalPoints, totalReferrals,
    periodRevenue, periodPurchases, payingUsers, activeDay, active7d, active30d, newUsersPeriod] = await Promise.all([
    prisma.user.count(),
    prisma.campaign.count(),
    prisma.campaign.count({ where: { status: 'COMPLETED' } }),
    prisma.purchase.count({ where: { status: 'PENDING' } }),
    prisma.purchase.count({ where: { status: 'APPROVED' } }),
    prisma.purchase.count({ where: { status: 'REJECTED' } }),
    prisma.task.count({ where: { status: 'VERIFIED' } }),
    prisma.user.aggregate({ _sum: { points: true, totalEarned: true, totalSpent: true } }),
    prisma.user.count({ where: { referredById: { not: null } } }),
    prisma.purchase.aggregate({ where: { status: 'APPROVED', approvedAt: { gte: from, lte: to } }, _sum: { priceCents: true }, _count: { _all: true } }),
    prisma.purchase.count({ where: { createdAt: { gte: from, lte: to } } }),
    prisma.purchase.findMany({ where: { status: 'APPROVED', approvedAt: { gte: from, lte: to } }, distinct: ['userId'], select: { userId: true } }),
    prisma.user.count({ where: { status: 'ACTIVE', lastLoginAt: { gte: activeSince, lte: to } } }),
    prisma.user.count({ where: { status: 'ACTIVE', lastLoginAt: { gte: active7, lte: to } } }),
    prisma.user.count({ where: { status: 'ACTIVE', lastLoginAt: { gte: active30, lte: to } } }),
    prisma.user.count({ where: { createdAt: { gte: from, lte: to } } }),
  ]);

  res.json({ success: true, stats: {
    users, campaigns, completedCampaigns, tasksDone, totalReferrals,
    purchases: { pending: pendingPurchases, approved: approvedPurchases, rejected: rejectedPurchases, period: periodPurchases },
    revenueCents: periodRevenue._sum.priceCents || 0,
    revenueCount: periodRevenue._count._all || 0,
    payingUsers: payingUsers.length,
    newUsersPeriod,
    activeUsers: { day: activeDay, days7: active7d, days30: active30d },
    period: { from, to },
    points: {
      inCirculation: (totalPoints._sum.points || 0n).toString(),
      totalEarned: (totalPoints._sum.totalEarned || 0n).toString(),
      totalSpent: (totalPoints._sum.totalSpent || 0n).toString(),
    },
  }});
});

const recalculateRevenue = asyncHandler(async (req, res) => {
  const approved = await prisma.purchase.aggregate({
    where: { status: 'APPROVED' },
    _sum: { priceCents: true },
    _count: { _all: true },
  });
  const payingUsers = await prisma.purchase.findMany({
    where: { status: 'APPROVED' }, distinct: ['userId'], select: { userId: true },
  });
  await logAdmin(req.user, 'REVENUE_RECALCULATE', null, {
    revenueCents: approved._sum.priceCents || 0,
    purchases: approved._count._all || 0,
    payingUsers: payingUsers.length,
  });
  res.json({ success: true, revenueCents: approved._sum.priceCents || 0, purchases: approved._count._all || 0, payingUsers: payingUsers.length, recalculatedAt: new Date() });
});

const topUsers = asyncHandler(async (_req, res) => {
  const items = await prisma.user.findMany({
    orderBy: { totalEarned: 'desc' },
    take: 10,
    select: { id: true, name: true, email: true, avatarUrl: true, points: true, totalEarned: true, createdAt: true, lastLoginAt: true },
  });
  res.json({
    success: true,
    items: items.map((user) => ({
      ...user,
      points: user.points.toString(),
      totalEarned: user.totalEarned.toString(),
    })),
  });
});

const chart = asyncHandler(async (req, res) => {
  const days = parseInt(req.query.days || '14', 10);
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  const sinceDay = new Date(since);
  sinceDay.setHours(0, 0, 0, 0);

  const [signups, tasks, purchases, logins] = await Promise.all([
    prisma.user.findMany({ where: { createdAt: { gte: sinceDay } }, select: { createdAt: true } }),
    prisma.task.findMany({ where: { createdAt: { gte: sinceDay } }, select: { createdAt: true } }),
    prisma.purchase.findMany({ where: { status: 'APPROVED', approvedAt: { gte: sinceDay } }, select: { approvedAt: true, priceCents: true } }),
    prisma.user.findMany({ where: { lastLoginAt: { gte: sinceDay } }, select: { lastLoginAt: true } }),
  ]);

  const buckets = {};
  for (let i = 0; i < days; i += 1) {
    const day = new Date(Date.now() - (days - 1 - i) * 24 * 60 * 60 * 1000);
    const key = day.toISOString().slice(0, 10);
    buckets[key] = { date: key, signups: 0, tasks: 0, revenueCents: 0, activeLogins: 0 };
  }
  for (const signup of signups) {
    const key = signup.createdAt.toISOString().slice(0, 10);
    if (buckets[key]) buckets[key].signups += 1;
  }
  for (const task of tasks) {
    const key = task.createdAt.toISOString().slice(0, 10);
    if (buckets[key]) buckets[key].tasks += 1;
  }
  for (const purchase of purchases) {
    const key = purchase.approvedAt.toISOString().slice(0, 10);
    if (buckets[key]) buckets[key].revenueCents += Number(purchase.priceCents || 0);
  }
  for (const login of logins) {
    const key = login.lastLoginAt.toISOString().slice(0, 10);
    if (buckets[key]) buckets[key].activeLogins += 1;
  }
  res.json({ success: true, series: Object.values(buckets) });
});

const adminLogs = asyncHandler(async (req, res) => {
  const { skip, take } = paginate(req.query.page, req.query.limit);
  const items = await prisma.adminLog.findMany({
    orderBy: { createdAt: 'desc' },
    skip,
    take,
    include: { actor: { select: { id: true, name: true, email: true, role: true } } },
  });
  res.json({ success: true, items });
});


const bcrypt = require('bcrypt');
const { ALL_PERMISSIONS, sanitizePermissions, effectivePermissions, ROLE_DEFAULTS } = require('../middleware/adminPermissions');

const listAdAnalytics = asyncHandler(async (req, res) => {
  const days = Math.min(Math.max(parseInt(req.query.days || '30', 10), 1), 365);
  const since = new Date(Date.now() - days * 86400000);
  const rows = await prisma.adImpression.groupBy({
    by: ['userId', 'type', 'event'],
    where: { createdAt: { gte: since } },
    _count: { _all: true },
  });
  const users = await prisma.user.findMany({
    where: { id: { in: [...new Set(rows.map(r => r.userId))] } },
    select: { id: true, name: true, email: true, role: true, gender: true, countryCode: true, createdAt: true },
  });
  const byUser = new Map();
  for (const r of rows) {
    // For Rewarded, count only COMPLETED as a watched ad. Other formats count VIEW.
    if ((r.type === 'REWARDED' && r.event !== 'COMPLETED') || (r.type !== 'REWARDED' && r.event !== 'VIEW')) continue;
    const item = byUser.get(r.userId) || { banner: 0, interstitial: 0, rewarded: 0, native: 0, customBanner: 0, total: 0 };
    const key = r.type.toLowerCase().replace('_', '');
    const map = { banner: 'banner', interstitial: 'interstitial', rewarded: 'rewarded', native: 'native', custombanner: 'customBanner' };
    const field = map[key];
    if (field) item[field] += Number(r._count._all);
    item.total += Number(r._count._all);
    byUser.set(r.userId, item);
  }
  const items = users.map(u => ({ ...u, ...(byUser.get(u.id) || {banner:0,interstitial:0,rewarded:0,native:0,customBanner:0,total:0}) }));
  items.sort((a,b) => b.total - a.total);
  const totals = items.reduce((a, x) => { a.banner+=x.banner; a.interstitial+=x.interstitial; a.rewarded+=x.rewarded; a.native+=x.native; a.customBanner+=x.customBanner; a.total+=x.total; return a; }, {banner:0,interstitial:0,rewarded:0,native:0,customBanner:0,total:0});
  totals.uniqueViewers = items.filter((x) => x.total > 0).length;
  res.json({ success: true, days, totals, items });
});

const recordAdEvent = asyncHandler(async (req, res) => {
  const type = String(req.body.type || '').toUpperCase();
  const event = String(req.body.event || 'VIEW').toUpperCase();
  const allowed = ['BANNER','INTERSTITIAL','REWARDED','NATIVE','CUSTOM_BANNER'];
  if (!allowed.includes(type)) throw new AppError('Invalid ad type', 400);
  if (!['VIEW','COMPLETED'].includes(event)) throw new AppError('Invalid ad event', 400);
  await prisma.adImpression.create({ data: { userId: req.user.id, type, event } });
  res.json({ success: true });
});

const listAdmins = asyncHandler(async (_req, res) => {
  const admins = await prisma.user.findMany({
    where: { role: { in: ['ADMIN','SUPER_ADMIN','MODERATOR','FINANCE'] } },
    orderBy: { createdAt: 'asc' },
    select: { id:true, name:true, email:true, role:true, status:true, freezeUntil:true, adminPermissions:true, createdAt:true, lastLoginAt:true }
  });
  // isProtected: the primary super admin cannot be edited, frozen or deleted (enforced below); the panel hides those buttons
  res.json({ success:true, permissions: ALL_PERMISSIONS, roleDefaults: ROLE_DEFAULTS, items: admins.map(a => ({ ...a, effectivePermissions: effectivePermissions(a), isProtected: isProtectedAdminEmail(a.email) })) });
});

// the primary super admin (from the hosting secrets; the historical default address is kept protected too)
function isProtectedAdminEmail(email) {
  const e = String(email || '').trim().toLowerCase();
  return !!e && (e === String(env.SEED_ADMIN_EMAIL || '').trim().toLowerCase() || e === 'admin1@tikboost.app');
}

const createAdmin = asyncHandler(async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const name = String(req.body.name || '').trim();
  const password = String(req.body.password || '');
  const role = String(req.body.role || 'ADMIN');
  if (!email || !name || password.length < 8) throw new AppError('Name, email and password (8+ chars) required', 400);
  if (!['ADMIN','MODERATOR','FINANCE'].includes(role)) throw new AppError('Invalid admin role', 400);
  const permissions = sanitizePermissions(req.body.permissions); // [] = the role defaults (least privilege)
  const exists = await prisma.user.findUnique({ where:{ email } });
  if (exists) throw new AppError('Email already exists', 409);
  const hash = await bcrypt.hash(password, env.BCRYPT_ROUNDS);
  const admin = await prisma.user.create({ data: { email, name, password:hash, role, referralCode: `ADM${randomCode(8)}`, adminPermissions: permissions, emailVerified: true, emailVerifiedAt: new Date(), authProvider: 'PASSWORD' } });
  await logAdmin(req.user, 'ADMIN_CREATE', admin.id, { email, role, permissions });
  res.status(201).json({ success:true, admin: { id:admin.id,name:admin.name,email:admin.email,role:admin.role,status:admin.status,adminPermissions:admin.adminPermissions } });
});

const updateAdmin = asyncHandler(async (req, res) => {
  const id = req.params.id;
  const target = await prisma.user.findUnique({ where:{id} });
  if (!target || !STAFF.includes(target.role)) throw new AppError('Admin not found',404);
  if (isProtectedAdminEmail(target.email)) throw new AppError('Primary super admin is protected',403);
  const self = target.id === req.user.id;
  const data = {};
  let revoke = false;
  if (req.body.name !== undefined) data.name = String(req.body.name).trim().slice(0, 100);
  if (req.body.role && req.body.role !== target.role) {
    if (self) throw new AppError('لا يمكنك تغيير دورك بنفسك', 403, 'SELF_ROLE_CHANGE');
    if (!['ADMIN','MODERATOR','FINANCE'].includes(req.body.role)) throw new AppError('Invalid admin role', 400);
    if (target.role === 'SUPER_ADMIN') throw new AppError('استخدم إدارة الأدوار لتغيير دور مشرف عام', 400, 'USE_ROLE_ENDPOINT');
    data.role = req.body.role;
  }
  if (Array.isArray(req.body.permissions)) {
    if (self) throw new AppError('لا يمكنك تعديل صلاحياتك بنفسك', 403, 'SELF_PERMISSION_CHANGE');
    data.adminPermissions = sanitizePermissions(req.body.permissions);
  }
  if (req.body.status === 'ACTIVE' || req.body.status === 'FROZEN') {
    if (self) throw new AppError('لا يمكنك تجميد حسابك', 403, 'SELF_STATUS_CHANGE');
    data.status = req.body.status;
    data.freezeUntil = req.body.status === 'FROZEN' ? new Date(Date.now()+env.FREEZE_DURATION_MIN*60000) : null;
    revoke = req.body.status === 'FROZEN';
  }
  if (req.body.password) {
    if (String(req.body.password).length < 10) throw new AppError('كلمة مرور المشرف 10 أحرف على الأقل', 400, 'WEAK_PASSWORD');
    data.password = await bcrypt.hash(String(req.body.password), env.BCRYPT_ROUNDS);
    revoke = true;
  }
  const admin = await prisma.$transaction(async (tx) => {
    const a = await tx.user.update({ where:{id}, data });
    if (revoke) await revokeSessions(tx, id);
    return a;
  });
  await logAdmin(req.user,'ADMIN_UPDATE',id,{ fields:Object.keys(data).filter((k) => k !== 'password'), passwordChanged: Boolean(data.password), permissions: data.adminPermissions });
  res.json({success:true,admin:{id:admin.id,name:admin.name,email:admin.email,role:admin.role,status:admin.status,freezeUntil:admin.freezeUntil,adminPermissions:admin.adminPermissions,effectivePermissions:effectivePermissions(admin)}});
});

const deleteAdmin = asyncHandler(async (req,res) => {
  // v1.6: removing an admin = revoking the admin access (the account and its audit history stay).
  const target = await prisma.user.findUnique({ where:{id:req.params.id}, select:{id:true,email:true,role:true} });
  if (!target || !STAFF.includes(target.role)) throw new AppError('Admin not found',404);
  if (isProtectedAdminEmail(target.email) || target.id === req.user.id) throw new AppError('Protected admin',403);
  if (target.role === 'SUPER_ADMIN') {
    const supers = await prisma.user.count({ where: { role: 'SUPER_ADMIN', status: 'ACTIVE', deletedAt: null } });
    if (supers <= 1) throw new AppError('لا يمكن إزالة آخر مشرف عام', 400, 'LAST_SUPER_ADMIN');
  }
  await prisma.$transaction(async (tx) => {
    await tx.user.update({ where:{id:target.id}, data:{ role:'USER', adminPermissions: null } });
    await revokeSessions(tx, target.id);
  });
  await logAdmin(req.user,'ADMIN_REVOKE',target.id,{email:target.email, previousRole: target.role});
  res.json({success:true, revoked:true});
});

module.exports = {
  listUsers,
  purchaseReceipt,
  userDetail,
  updateUser,
  deleteUser,
  freezeUser,
  unfreezeUser,
  banUser,
  grantPoints,
  updateRole,
  listCampaigns,
  campaignAction,
  listPurchases,
  approvePurchase,
  rejectPurchase,
  listReports,
  resolveReport,
  listPasswordResetRequests,
  revealPasswordResetCode,
  regeneratePasswordResetCode,
  cancelPasswordResetRequest,
  getRewardSettings,
  updateRewardSettings,
  getAdSettings,
  updateAdSettings,
  getAppSettings,
  updateAppSettings,
  getPricingSettings,
  updatePricingSettings,
  getPaymentSettings,
  updatePaymentSettings,
  listWheelPrizes,
  updateWheelPrize,
  createWheelPrize,
  deleteWheelPrize,
  stats,
  recalculateRevenue,
  topUsers,
  chart,
  adminLogs,
  listAdAnalytics, recordAdEvent, listAdmins, createAdmin, updateAdmin, deleteAdmin,
};
