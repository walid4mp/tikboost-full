const bcrypt = require('bcrypt');
const { body } = require('express-validator');
const prisma = require('../config/db');
const env = require('../config/env');
const { AppError } = require('../utils/errors');
const { signAccess, signRefresh, verifyRefresh } = require('../utils/jwt');
const {
  randomCode,
  randomToken,
  truthyIp,
  asyncHandler,
} = require('../utils/helpers');
const { adjustPoints } = require('../services/points.service');

const { notify } = require('../services/notifications.service');
const { getSettings } = require('../services/appSettings.service');
const accounts = require('../services/accounts.service');
const mailer = require('../services/mailer.service');
const { cleanEmailInput, addressProblem, findUserByEmail, hashEmail } = require('../utils/emailAddress');
const {
  setAuthCookies,
  clearAuthCookies,
  readRefreshToken,
} = require('../utils/authCookies');

/**
 * E-mail input: the raw value is kept on req.emailRaw (to find accounts created before v1.6), then invisible
 * direction marks are removed and Arabic/Persian digits become ASCII before validation + normalisation.
 * New accounts must use a plain ASCII address: providers (Brevo…) reject anything else, so the user would
 * never receive the verification or reset code.
 */
function emailField({ requireAscii = false } = {}) {
  let chain = body('email')
    .customSanitizer((v, { req }) => { req.emailRaw = v; return cleanEmailInput(v); })
    .isEmail().withMessage('اكتب بريداً إلكترونياً صحيحاً.');
  if (requireAscii) {
    chain = chain.custom((v) => {
      const problem = addressProblem(v);
      if (problem === 'NON_ASCII') throw new Error('اكتب البريد الإلكتروني بحروف وأرقام إنجليزية فقط (مثال: name@gmail.com).');
      if (problem) throw new Error('اكتب بريداً إلكترونياً صحيحاً (مثال: name@gmail.com).');
      return true;
    });
  }
  return chain.normalizeEmail();
}

const validateSignup = [
  emailField({ requireAscii: true }),
  body('password')
    .isLength({ min: 8, max: 64 })
    .withMessage('Password must be 8-64 chars'),
  body('deviceId').isString().trim().isLength({ min: 32, max: 255 }).withMessage('deviceId required'),
  body('name')
    .isString()
    .trim()
    .isLength({ min: 2, max: 50 })
    .withMessage('Name required'),
  body('referralCode')
    .optional({ values: 'falsy' })
    .isString()
    .trim()
    .isLength({ min: 4, max: 20 }),
];

const validateLogin = [
  emailField(),
  body('password')
    .isString()
    .isLength({ min: 1, max: 128 })
    .withMessage('Password required'),
];

const validateGoogleLogin = [
  emailField(),
  body('name')
    .optional({ values: 'falsy' })
    .isString()
    .trim()
    .isLength({ min: 2, max: 50 }),
  body('idToken').isString().isLength({ min: 20, max: 5000 }).withMessage('Google ID token required'),
  body('deviceId').isString().trim().isLength({ min: 32, max: 255 }).withMessage('deviceId required'),
  body('googleId')
    .isString()
    .trim()
    .isLength({ min: 10, max: 255 })
    .withMessage('googleId required'),
  // v1.8: a friend invited with a referral code can also join with Google (the code used to be ignored here)
  body('referralCode').optional({ values: 'falsy' }).isString().trim().isLength({ min: 4, max: 32 }),
];

const validateVerifyEmail = [
  emailField(),
  body('code').isString().trim().isLength({ min: 6, max: 6 }).isNumeric().withMessage('Invalid code'),
  body('deviceId').isString().trim().isLength({ min: 32, max: 255 }).withMessage('deviceId required'),
];

const validateResendVerification = [
  emailField(),
];

const validateRefresh = [
  body('refreshToken')
    .optional({ values: 'falsy' })
    .isString()
    .trim()
    .isLength({ min: 20 })
    .withMessage('Invalid refresh token'),
  body().custom((_value, { req }) => {
    if (readRefreshToken(req)) return true;
    throw new Error('Missing refresh token');
  }),
];

const validateForgotPassword = [
  emailField(),
];

const validateResetPassword = [
  emailField(),
  body('code')
    .isString()
    .isLength({ min: 6, max: 6 })
    .isNumeric()
    .withMessage('Invalid reset code'),
  body('newPassword')
    .isString()
    .isLength({ min: 8, max: 64 })
    .withMessage('Password must be 8-64 chars'),
  body('confirmPassword')
    .isString()
    .custom((value, { req }) => String(value) === String(req.body.newPassword))
    .withMessage('Passwords do not match'),
];

/**
 * App versions released before e-mail verification cannot show the code screen. Refuse their sign-ups up-front
 * (before anything is created or e-mailed) with a message they display as-is, instead of leaving an account they
 * cannot activate. Current apps declare the feature: header `X-TIKBOZ-Features: email-otp` (or body.clientFeatures).
 * Existing accounts are not affected: login keeps working for every app version.
 */
function clientSupportsEmailOtp(req) {
  const fromBody = req.body && req.body.clientFeatures;
  const list = [
    ...(Array.isArray(fromBody) ? fromBody : String(fromBody || '').split(',')),
    ...String((req.headers && req.headers['x-tikboz-features']) || '').split(','),
  ];
  return list.map((x) => String(x).trim().toLowerCase()).includes('email-otp');
}
function requireEmailOtpClient(req, _res, next) {
  if (clientSupportsEmailOtp(req)) return next();
  return next(new AppError('حدّث تطبيق TIKBOZ إلى آخر إصدار من Google Play لإنشاء حساب جديد: أصبح تأكيد البريد الإلكتروني إلزامياً.', 426, 'APP_UPDATE_REQUIRED'));
}

const signup = asyncHandler(async (req, res) => {
  const result = await accounts.signup({
    email: req.body.email,
    password: req.body.password,
    name: req.body.name,
    deviceId: req.body.deviceId,
    referralCode: req.body.referralCode,
    ip: truthyIp(req),
  });
  // No tokens and no welcome bonus here: both are released by POST /auth/verify-email.
  res.status(201).json({ success: true, ...result });
});

const verifyEmail = asyncHandler(async (req, res) => {
  const out = await accounts.verifyEmail({
    email: req.body.email,
    emailRaw: req.emailRaw,
    code: req.body.code,
    deviceId: req.body.deviceId,
    ip: truthyIp(req),
    issueTokens,
  });
  setAuthCookies(res, out.tokens.accessToken, out.tokens.refreshToken);
  res.json({
    success: true,
    user: sanitize(out.user),
    accessToken: out.tokens.accessToken,
    refreshToken: out.tokens.refreshToken,
    welcomeBonus: out.welcomeBonus,
  });
});

const resendVerification = asyncHandler(async (req, res) => {
  const info = await accounts.resendVerification({ email: req.body.email, emailRaw: req.emailRaw, ip: truthyIp(req) });
  res.json({ success: true, ...info });
});

/**
 * Decides which deviceId to store on a successful LOGIN.
 *
 * deviceId is a unique anti-abuse marker recorded at signup (one welcome bonus
 * per install). Signing in must never fail because of it: an existing account
 * keeps the value it already has, and an account without one only adopts the
 * current device when no other account owns it. Previously every login tried to
 * overwrite it, so any device that had registered another account (or that
 * belonged to an admin testing on a shared phone) hit a unique-constraint error
 * and showed "Device already linked to another account".
 */
async function deviceIdForLogin(user, deviceId) {
  if (user.deviceId) return user.deviceId;
  const candidate = String(deviceId || '').trim().slice(0, 255);
  if (!candidate) return null;
  const owner = await prisma.user.findUnique({ where: { deviceId: candidate }, select: { id: true } });
  return owner && owner.id !== user.id ? null : candidate;
}

const login = asyncHandler(async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const { password, deviceId } = req.body;

  const user = await findUserByEmail(prisma, email, req.emailRaw);
  if (!user) {
    throw new AppError('Invalid credentials', 401, 'INVALID_CRED');
  }

  const ok = await bcrypt.compare(password, user.password);
  if (!ok) {
    throw new AppError('Invalid credentials', 401, 'INVALID_CRED');
  }

  if (user.deletedAt) throw new AppError('Invalid credentials', 401, 'INVALID_CRED');
  assertUserCanLogin(user);
  if (!user.emailVerified) throw await accounts.loginBlockedByVerification(user, truthyIp(req));

  await prisma.user.update({
    where: { id: user.id },
    data: {
      lastLoginAt: new Date(),
      deviceId: await deviceIdForLogin(user, deviceId),
      lastIp: truthyIp(req),
    },
  });

  const freshUser = await prisma.user.findUnique({ where: { id: user.id } });
  const tokens = await issueTokens(freshUser);
  setAuthCookies(res, tokens.accessToken, tokens.refreshToken);

  res.json({
    success: true,
    user: sanitize(freshUser),
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
  });
});

const googleLogin = asyncHandler(async (req, res) => {
  if (!env.ENABLE_GOOGLE_LOGIN) {
    throw new AppError(
      'Google login is disabled on this server',
      503,
      'GOOGLE_DISABLED',
    );
  }

  const email = String(req.body.email || '').trim().toLowerCase();
  const { name, googleId, deviceId, idToken } = req.body;
  if (!env.GOOGLE_CLIENT_ID) throw new AppError('Google OAuth is not configured on the server', 503, 'GOOGLE_OAUTH_NOT_CONFIGURED');
  let googleClaims;
  try {
    const verifyResponse = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(String(idToken))}`, { signal: AbortSignal.timeout(8000) });
    if (!verifyResponse.ok) throw new Error('Google token rejected');
    googleClaims = await verifyResponse.json();
    if (googleClaims.aud !== env.GOOGLE_CLIENT_ID || googleClaims.email_verified !== 'true' || !googleClaims.sub || !googleClaims.email) throw new Error('Google token claims invalid');
  } catch (_) {
    throw new AppError('تعذر التحقق من حساب Google. أعد المحاولة أو تحقق من إعداد OAuth.', 401, 'GOOGLE_TOKEN_INVALID');
  }
  const verifiedEmail = String(googleClaims.email).trim().toLowerCase();
  const verifiedGoogleId = String(googleClaims.sub);
  if (String(email).toLowerCase() !== verifiedEmail || String(googleId) !== verifiedGoogleId) throw new AppError('بيانات Google لا تطابق الرمز الموثق.', 401, 'GOOGLE_IDENTITY_MISMATCH');

  const settings = await getSettings();
  let user = await prisma.user.findUnique({ where: { email } });

  if (!user) {
    const normalizedDeviceId = String(deviceId || '').trim().slice(0, 255);
    if (normalizedDeviceId.length < 32) throw new AppError('تعذر التحقق من هوية تثبيت التطبيق. حدّث التطبيق وحاول مجدداً.', 400, 'DEVICE_ID_REQUIRED');
    if (normalizedDeviceId) {
      const priorInstall = await prisma.user.findUnique({ where: { deviceId: normalizedDeviceId }, select: { id: true } });
      if (priorInstall) throw new AppError('تم استخدام هذا التثبيت لإنشاء حساب من قبل. لا يمكن تكرار مكافأة الترحيب.', 409, 'WELCOME_BONUS_ALREADY_CLAIMED');
    }
    const hash = await bcrypt.hash(`google-${googleId}`, env.BCRYPT_ROUNDS);
    // v1.8: the referral code (if any) is checked BEFORE the account is created, like the e-mail signup
    const referral = require('../services/referralWheel.service');
    const code = req.body.referralCode ? String(req.body.referralCode).trim().toUpperCase() : null;
    let referrer = null;
    if (code) {
      referrer = await prisma.user.findUnique({ where: { referralCode: code } });
      if (!referrer || referrer.deletedAt) throw new AppError('Referral code is invalid', 400, 'INVALID_REFERRAL_CODE');
    }
    const cfg = await referral.getConfig();
    const notes = [];

    const createdUser = await prisma.$transaction(async (tx) => {
      const u = await tx.user.create({
        data: {
          email,
          password: hash,
          name: (name || email.split('@')[0]).trim(),
          role: 'USER',
          referralCode: randomCode(8),
          referredById: referrer ? referrer.id : null,
          emailVerified: true,
          emailVerifiedAt: new Date(),
          authProvider: 'GOOGLE',
          avatarUrl: null,
          deviceId: normalizedDeviceId || null,
          signupIp: truthyIp(req) || null,
          lastIp: truthyIp(req),
          lastLoginAt: new Date(),
        },
      });
      await adjustPoints(u.id, BigInt(settings.rewards.signupBonusPoints || 5000), 'SIGNUP_BONUS', { note: 'Google signup bonus' }, tx);
      if (referrer) {
        const invite = await referral.registerInvite(tx, { referrer, referee: u, refereeDeviceId: normalizedDeviceId, refereeIp: truthyIp(req), cfg });
        if (invite && invite.status !== 'REJECTED') {
          notes.push([referrer.id, 'صديق جديد انضم 💰', `انضم ${u.name} عبر رابطك.`, 'reward']);
          const newBonus = BigInt(settings.rewards.referralNewUserBonusPoints || 0);
          if (newBonus > 0n) await adjustPoints(u.id, newBonus, 'REFERRAL_BONUS', { kind: 'REFERRAL_WELCOME', refType: 'Referrer', refId: referrer.id, idempotencyKey: `ref-welcome:${u.id}`, note: 'Referral welcome bonus' }, tx);
          await referral.qualifyInviteForReferee(tx, u.id, cfg, notes);
        }
      }
      return u;
    }, { timeout: 20000, maxWait: 10000 });
    for (const n of notes) { try { await notify(...n); } catch (_) { /* best effort */ } }

    user = await prisma.user.findUnique({ where: { id: createdUser.id } });
  } else {
    if (user.deletedAt) throw new AppError('Invalid credentials', 401, 'INVALID_CRED');
    assertUserCanLogin(user);
    // Google proved ownership of this mailbox: an unverified pending signup becomes verified,
    // and legacy Google-created accounts (random password) are flagged so deletion does not ask for a password.
    const heal = {};
    if (!user.emailVerified) { heal.emailVerified = true; heal.emailVerifiedAt = new Date(); }
    if (user.authProvider !== 'GOOGLE' && (await bcrypt.compare(`google-${googleId}`, user.password))) heal.authProvider = 'GOOGLE';
    if (Object.keys(heal).length) user = await prisma.user.update({ where: { id: user.id }, data: heal });

    await prisma.user.update({
      where: { id: user.id },
      data: {
        lastLoginAt: new Date(),
        deviceId: await deviceIdForLogin(user, deviceId),
        lastIp: truthyIp(req),
      },
    });

    user = await prisma.user.findUnique({ where: { id: user.id } });
  }

  const tokens = await issueTokens(user);
  setAuthCookies(res, tokens.accessToken, tokens.refreshToken);

  res.json({
    success: true,
    user: sanitize(user),
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
  });
});

const refresh = asyncHandler(async (req, res) => {
  const refreshToken = readRefreshToken(req);

  let payload;
  try {
    payload = verifyRefresh(refreshToken);
  } catch {
    clearAuthCookies(res);
    throw new AppError('Invalid refresh token', 401, 'INVALID_REFRESH');
  }

  const stored = await prisma.refreshToken.findUnique({
    where: { token: refreshToken },
  });

  if (!stored || stored.revoked) {
    clearAuthCookies(res);
    throw new AppError('Refresh revoked', 401, 'REFRESH_REVOKED');
  }

  if (stored.expiresAt <= new Date()) {
    await prisma.refreshToken
      .update({
        where: { token: refreshToken },
        data: { revoked: true },
      })
      .catch(() => {});
    clearAuthCookies(res);
    throw new AppError('Refresh expired', 401, 'REFRESH_EXPIRED');
  }

  const user = await prisma.user.findUnique({ where: { id: payload.sub } });
  if (!user) {
    clearAuthCookies(res);
    throw new AppError('User not found', 401, 'USER_NOT_FOUND');
  }

  if (user.deletedAt || !user.emailVerified) {
    clearAuthCookies(res);
    throw new AppError('Session no longer valid', 401, 'SESSION_REVOKED');
  }
  assertUserCanLogin(user);

  await prisma.refreshToken.update({
    where: { token: refreshToken },
    data: { revoked: true },
  });

  const freshUser = await prisma.user.findUnique({ where: { id: user.id } });
  const tokens = await issueTokens(freshUser);
  setAuthCookies(res, tokens.accessToken, tokens.refreshToken);

  res.json({
    success: true,
    user: sanitize(freshUser),
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
  });
});

const crypto = require('crypto');

function resetOtpKey() {
  const configured = env.RESET_OTP_ENCRYPTION_KEY || env.JWT_ACCESS_SECRET;
  return crypto.createHash('sha256').update(String(configured)).digest();
}

function encryptResetOtp(otp) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', resetOtpKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(otp, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64url')}.${tag.toString('base64url')}.${ciphertext.toString('base64url')}`;
}

function hashResetOtp(userId, otp) {
  return crypto.createHmac('sha256', resetOtpKey()).update(`${userId}:${otp}`).digest('hex');
}

function decryptResetOtp(payload) {
  const [ivRaw, tagRaw, dataRaw] = String(payload || '').split('.');
  if (!ivRaw || !tagRaw || !dataRaw) throw new Error('Invalid encrypted OTP');
  const decipher = crypto.createDecipheriv('aes-256-gcm', resetOtpKey(), Buffer.from(ivRaw, 'base64url'));
  decipher.setAuthTag(Buffer.from(tagRaw, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(dataRaw, 'base64url')), decipher.final()]).toString('utf8');
}

const genericResetMessage = 'إذا كان البريد مسجلاً لدينا فقد أرسلنا رمز الاستعادة إلى بريدك الإلكتروني.';

// Per-address cool-down applied to EVERY address (known or not): the answer never reveals whether an account
// exists. In-memory (one Render instance); the IP limiter on the route is the second layer.
const RESET_COOLDOWN_MS = 60 * 1000;
const resetCooldown = new Map();
function resetCooldownLeft(key, now = Date.now()) {
  for (const [k, until] of resetCooldown) if (until <= now) resetCooldown.delete(k);
  const until = resetCooldown.get(key);
  return until && until > now ? Math.ceil((until - now) / 1000) : 0;
}
function resetTtlMinutes() {
  // Spec: a reset code lives 10–15 minutes.
  return Math.max(10, Math.min(Number(env.PASSWORD_RESET_TTL_MIN) || 10, 15));
}

const forgotPassword = asyncHandler(async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const ip = truthyIp(req) || req.ip || '';
  const now = new Date();

  const key = hashEmail(email);
  const wait = resetCooldownLeft(key);
  if (wait > 0) {
    throw new AppError(`انتظر ${wait} ثانية قبل طلب رمز جديد.`, 429, 'RESET_COOLDOWN').withData({ retryAfterSeconds: wait });
  }
  resetCooldown.set(key, Date.now() + RESET_COOLDOWN_MS);

  // Never pretend a code was sent when the e-mail service cannot send anything (same answer for everybody).
  if (typeof mailer.providerStatus === 'function' && !mailer.providerStatus().ready) {
    resetCooldown.delete(key);
    throw new AppError('خدمة البريد غير متاحة حالياً. حاول بعد قليل أو تواصل مع الدعم.', 503, 'EMAIL_UNAVAILABLE');
  }

  const user = await findUserByEmail(prisma, email, req.emailRaw);
  if (!user || user.deletedAt) return res.json({ success: true, message: genericResetMessage, expiresInMinutes: resetTtlMinutes() });

  // A new request invalidates every previous pending request for this user.
  await prisma.passwordResetToken.updateMany({
    where: { userId: user.id, status: 'PENDING' },
    data: { status: 'EXPIRED', usedAt: now },
  });

  const rawCode = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  const tokenHash = hashResetOtp(user.id, rawCode);
  const ttlMin = resetTtlMinutes();

  const created = await prisma.passwordResetToken.create({
    data: {
      userId: user.id,
      tokenHash,
      // encrypted copy: lets an admin WITH the "password_reset_reveal" permission help a user whose mailbox is
      // unreachable (every reveal is audited). Never returned by list endpoints.
      encryptedCode: encryptResetOtp(rawCode),
      expiresAt: new Date(Date.now() + ttlMin * 60 * 1000),
      attempts: 0,
      status: 'PENDING',
      requestIp: ip || null,
    },
  });

  try {
    await mailer.sendPasswordResetCode(user.email, rawCode, ttlMin, { userId: user.id, refType: 'PasswordResetToken', refId: created.id });
  } catch (err) {
    const reason = err.emailErrorCode || err.code || 'SEND_FAILED';
    console.error(`[auth] password reset e-mail failed: ${reason}`); // no address, no code
    resetCooldown.delete(key); // the user may retry at once
    if (reason === 'INVALID_RECIPIENT') {
      throw new AppError('تعذّر إرسال الرمز لأن البريد المسجّل في الحساب غير صالح للاستلام. تواصل مع الدعم لتصحيحه.', 422, 'EMAIL_UNDELIVERABLE');
    }
    throw new AppError('تعذّر إرسال رمز الاستعادة الآن بسبب خدمة البريد. حاول بعد قليل.', 503, 'EMAIL_SEND_FAILED');
  }

  res.json({ success: true, message: genericResetMessage, expiresInMinutes: ttlMin });
});

const RESET_MAX_ATTEMPTS = 5;

const resetPassword = asyncHandler(async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const rawCode = String(req.body.code || req.body.token || '').trim();
  const { newPassword } = req.body;
  const invalid = () => new AppError('رمز إعادة التعيين غير صالح أو منتهي الصلاحية', 400, 'RESET_TOKEN_INVALID');

  const user = await findUserByEmail(prisma, email, req.emailRaw);
  if (!user || user.deletedAt) throw invalid();

  const record = await prisma.passwordResetToken.findFirst({
    where: { userId: user.id, status: 'PENDING', expiresAt: { gt: new Date() } },
    orderBy: { createdAt: 'desc' },
  });
  if (!record) throw invalid();

  // Reserve one attempt atomically BEFORE comparing: concurrent guesses can never exceed the limit.
  const reserved = await prisma.passwordResetToken.updateMany({
    where: { id: record.id, status: 'PENDING', attempts: { lt: RESET_MAX_ATTEMPTS } },
    data: { attempts: { increment: 1 } },
  });
  if (reserved.count !== 1) {
    await prisma.passwordResetToken.updateMany({ where: { id: record.id, status: 'PENDING' }, data: { status: 'LOCKED' } }).catch(() => {});
    throw new AppError(`تم قفل طلب الاستعادة بعد ${RESET_MAX_ATTEMPTS} محاولات. اطلب رمزاً جديداً.`, 429, 'RESET_LOCKED');
  }
  const attempts = record.attempts + 1;

  if (!/^\d{6}$/.test(rawCode) || hashResetOtp(user.id, rawCode) !== record.tokenHash) {
    if (attempts >= RESET_MAX_ATTEMPTS) {
      await prisma.passwordResetToken.updateMany({ where: { id: record.id, status: 'PENDING' }, data: { status: 'LOCKED' } });
      throw new AppError(`تم قفل طلب الاستعادة بعد ${RESET_MAX_ATTEMPTS} محاولات. اطلب رمزاً جديداً.`, 429, 'RESET_LOCKED');
    }
    throw new AppError(`رمز إعادة التعيين غير صحيح. المحاولات المتبقية: ${RESET_MAX_ATTEMPTS - attempts}.`, 400, 'RESET_CODE_INVALID')
      .withData({ attemptsLeft: RESET_MAX_ATTEMPTS - attempts });
  }

  const hash = await bcrypt.hash(newPassword, env.BCRYPT_ROUNDS);

  await prisma.$transaction(async (tx) => {
    // single use: only ONE request can move this code from PENDING to USED
    const used = await tx.passwordResetToken.updateMany({
      where: { id: record.id, status: 'PENDING', expiresAt: { gt: new Date() } },
      data: { usedAt: new Date(), status: 'USED' },
    });
    if (used.count !== 1) throw invalid();
    await tx.user.update({ where: { id: record.userId }, data: { password: hash, authProvider: 'PASSWORD', sessionVersion: { increment: 1 } } });
    await tx.refreshToken.updateMany({ where: { userId: record.userId }, data: { revoked: true } });
  });

  res.json({ success: true, message: 'تم تغيير كلمة المرور بنجاح، وتم تسجيل الخروج من جميع الأجهزة. يمكنك تسجيل الدخول الآن.' });
});

const logout = asyncHandler(async (req, res) => {
  const refreshToken = readRefreshToken(req);

  if (refreshToken) {
    await prisma.refreshToken
      .updateMany({
        where: { token: refreshToken },
        data: { revoked: true },
      })
      .catch(() => {});
  }

  clearAuthCookies(res);
  res.json({ success: true });
});

const me = asyncHandler(async (req, res) => {
  const user = await prisma.user.findUnique({
    where: { id: req.user.id },
    include: {
      _count: {
        select: {
          campaigns: true,
          tasks: true,
          referrals: true,
        },
      },
    },
  });

  // v1.6: VIP state (badge, plan, rewards) and referral numbers decided by the server
  const vipService = require('../services/vip.service');
  const referralAdmin = require('../services/referralAdmin.service');
  const [vip, referrals] = await Promise.all([vipService.statusFor(user), referralAdmin.statsFor(prisma, user)]);
  const out = sanitize(user);
  delete out.adminPermissions;
  res.json({
    success: true,
    user: { ...out, vip, referralStats: { invited: referrals.invitedCount, successful: referrals.successfulCount, pending: referrals.pendingCount } },
  });
});

function assertUserCanLogin(user) {
  if (user.status === 'BANNED') {
    throw new AppError('Account banned', 403, 'BANNED');
  }

  if (
    user.status === 'FROZEN' &&
    user.freezeUntil &&
    user.freezeUntil > new Date()
  ) {
    throw new AppError(
      `Account frozen until ${user.freezeUntil.toISOString()}`,
      403,
      'FROZEN',
    );
  }
}

async function issueTokens(user, client = prisma) {
  const accessToken = signAccess({ sub: user.id, role: user.role, tv: user.sessionVersion || 0 });
  const refreshToken = signRefresh({
    sub: user.id,
    role: user.role,
    type: 'refresh',
    jti: randomToken(16),
  });

  const payload = verifyRefresh(refreshToken);

  await client.refreshToken.create({
    data: {
      userId: user.id,
      token: refreshToken,
      expiresAt: new Date(payload.exp * 1000),
    },
  });

  return { accessToken, refreshToken };
}

function sanitize(user) {
  if (!user) return null;

  const plain = typeof user.toJSON === 'function' ? user.toJSON() : { ...user };
  delete plain.password;

  return toSerializable(plain);
}

function toSerializable(value) {
  return JSON.parse(
    JSON.stringify(value, (_key, current) =>
      typeof current === 'bigint' ? current.toString() : current,
    ),
  );
}

module.exports = {
  issueTokens,
  requireEmailOtpClient,
  clientSupportsEmailOtp,
  validateSignup,
  validateLogin,
  validateGoogleLogin,
  validateVerifyEmail,
  validateResendVerification,
  validateRefresh,
  validateForgotPassword,
  validateResetPassword,
  signup,
  verifyEmail,
  resendVerification,
  login,
  googleLogin,
  refresh,
  forgotPassword,
  resetPassword,
  logout,
  me,
};
