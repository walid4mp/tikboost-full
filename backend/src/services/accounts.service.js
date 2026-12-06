/**
 * Account lifecycle: signup (unverified) -> e-mail OTP -> activation + one-time welcome bonus,
 * login gate, change password, permanent (anonymising) account deletion.
 * Every session-killing action bumps User.sessionVersion (invalidates JWT access tokens at once)
 * and revokes all refresh tokens.
 */
const bcrypt = require('bcrypt');
const crypto = require('crypto');
const prisma = require('../config/db');
const env = require('../config/env');
const { AppError } = require('../utils/errors');
const { adjustPoints } = require('./points.service');
const { notify } = require('./notifications.service');
const { getSettings } = require('./appSettings.service');
const otp = require('./emailOtp.service');
const mailer = require('./mailer.service');
const referral = require('./referralWheel.service');
const { randomCode } = require('../utils/helpers');
const { findUserByEmail } = require('../utils/emailAddress');

const norm = (e) => String(e || '').trim().toLowerCase();

async function sendCodeMail(kind, email, code, ttl, meta = {}) {
  try {
    if (kind === 'VERIFY_EMAIL') await mailer.sendVerificationCode(email, code, ttl, meta);
    else await mailer.sendAccountDeletionCode(email, code, ttl, meta);
    return true;
  } catch (e) {
    const reason = e.emailErrorCode || e.code || 'SEND_FAILED';
    console.error(`[accounts] e-mail send failed (${kind}): ${reason}`); // never the address or the code
    if (reason === 'INVALID_RECIPIENT') {
      throw new AppError('البريد الإلكتروني المسجّل غير صالح لاستقبال الرسائل. اكتبه بحروف وأرقام إنجليزية فقط أو تواصل مع الدعم.', 422, 'EMAIL_UNDELIVERABLE');
    }
    throw new AppError('تعذر إرسال البريد الإلكتروني الآن. حاول بعد قليل.', 503, 'EMAIL_SEND_FAILED');
  }
}

/** Issues + e-mails a verification code. Throws RESEND_* (429) or EMAIL_SEND_FAILED (503). */
async function sendVerification(user, ip) {
  const issued = await otp.issue(user.id, 'VERIFY_EMAIL', { ip });
  try {
    await sendCodeMail('VERIFY_EMAIL', user.email, issued.code, issued.expiresInMinutes, { userId: user.id, refType: 'EmailOtp' });
  } catch (e) {
    // let the user retry immediately: a code that was never delivered must not eat the cool-down/quota
    await prisma.emailOtp.deleteMany({ where: { userId: user.id, purpose: 'VERIFY_EMAIL', consumedAt: null } });
    throw e;
  }
  return { resendAfterSeconds: issued.resendAfterSeconds, expiresInMinutes: issued.expiresInMinutes };
}

/* ------------------------------------------------------------------ signup */

async function signup({ email, password, name, deviceId, referralCode, ip }) {
  email = norm(email);
  const dev = String(deviceId || '').trim().slice(0, 255);
  if (dev.length < 32) throw new AppError('تعذر التحقق من هوية تثبيت التطبيق. حدّث التطبيق وحاول مجدداً.', 400, 'DEVICE_ID_REQUIRED');

  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing && (existing.emailVerified || existing.deletedAt)) throw new AppError('Email already in use', 409, 'EMAIL_USED');
  if (existing) {
    // abandoned, still-unverified signup: never overwrite its password (prevents hijacking), just re-send the code
    const info = await sendVerification(existing, ip);
    return { needsVerification: true, email, ...info };
  }

  const prior = await prisma.user.findUnique({ where: { deviceId: dev }, select: { id: true, deletedAt: true } });
  if (prior && !prior.deletedAt) throw new AppError('تم استخدام هذا التثبيت لإنشاء حساب من قبل. لا يمكن تكرار مكافأة الترحيب.', 409, 'WELCOME_BONUS_ALREADY_CLAIMED');

  const cfg = await referral.getConfig();
  const code = referralCode ? String(referralCode).trim().toUpperCase() : null;
  let referrer = null;
  if (code) {
    referrer = await prisma.user.findUnique({ where: { referralCode: code } });
    if (!referrer || referrer.deletedAt) throw new AppError('Referral code is invalid', 400, 'INVALID_REFERRAL_CODE');
  }
  const passwordHash = await bcrypt.hash(password, env.BCRYPT_ROUNDS);

  const user = await prisma.$transaction(async (tx) => {
    const u = await tx.user.create({
      data: {
        email, password: passwordHash, name: String(name).trim(), role: 'USER', referralCode: randomCode(8),
        referredById: referrer ? referrer.id : null, signupIp: ip || null, emailVerified: false, authProvider: 'PASSWORD',
        // deviceId is claimed at verification (so abandoned signups never lock a device)
      },
    });
    if (referrer) await referral.registerInvite(tx, { referrer, referee: u, refereeDeviceId: dev, refereeIp: ip, cfg });
    return u;
  });

  // if the mail provider fails the account still exists: the app can request a new code (resend / login)
  const info = await sendVerification(user, ip);
  return { needsVerification: true, email, ...info };
}

/* ------------------------------------------------------------------ verify */

async function verifyEmail({ email, emailRaw, code, deviceId, ip, issueTokens }) {
  email = norm(email);
  const user = await findUserByEmail(prisma, email, emailRaw);
  if (!user || user.deletedAt) throw new AppError('الرمز غير صحيح.', 400, 'CODE_INVALID');
  if (user.emailVerified) throw new AppError('البريد مؤكد بالفعل. سجّل الدخول.', 409, 'ALREADY_VERIFIED');

  await otp.verify(user.id, 'VERIFY_EMAIL', code);

  const dev = String(deviceId || '').trim().slice(0, 255);
  const settings = await getSettings();
  const cfg = await referral.getConfig();
  const notifications = [];

  const result = await prisma.$transaction(async (tx) => {
    await referral.lockUser(tx, user.id);
    const flip = await tx.user.updateMany({ where: { id: user.id, emailVerified: false }, data: { emailVerified: true, emailVerifiedAt: new Date() } });
    if (flip.count !== 1) throw new AppError('البريد مؤكد بالفعل. سجّل الدخول.', 409, 'ALREADY_VERIFIED');

    // one welcome bonus per install: only if the device id is free (or already ours)
    let bonusGranted = 0n;
    let deviceOk = false;
    if (dev.length >= 32) {
      const owner = await tx.user.findUnique({ where: { deviceId: dev }, select: { id: true } });
      deviceOk = !owner || owner.id === user.id;
    }
    const already = await tx.pointLog.findFirst({ where: { userId: user.id, reason: 'SIGNUP_BONUS' } });
    if (deviceOk && !already) {
      await tx.user.update({ where: { id: user.id }, data: { deviceId: dev } });
      bonusGranted = BigInt(settings.rewards.signupBonusPoints || 5000);
      await adjustPoints(user.id, bonusGranted, 'SIGNUP_BONUS', { note: 'Welcome bonus (e-mail verified)' }, tx);
      notifications.push([user.id, 'مرحباً بك في TIKBOZ 🎉', `تم تأكيد بريدك وحصلت على ${bonusGranted} نقطة ترحيبية.`, 'reward']);
    }

    // referral rewards + invite qualification (only after verification)
    const invite = await tx.referralInvite.findUnique({ where: { refereeId: user.id } });
    if (invite && invite.status !== 'REJECTED' && user.referredById) {
      const exists = await tx.pointLog.findFirst({ where: { userId: user.referredById, reason: 'REFERRAL_BONUS', refType: 'User', refId: user.id } });
      if (!exists) {
        const bonus = settings.referralProgram?.perQualifiedEnabled === false ? 0n : BigInt(settings.rewards.referralBonusPoints || 0);
        if (bonus > 0n) await adjustPoints(user.referredById, bonus, 'REFERRAL_BONUS', { refType: 'User', refId: user.id, note: 'Referral signup (verified)' }, tx);
        notifications.push([user.referredById, 'صديق جديد انضم 💰', `انضم ${user.name} عبر رابطك وأكّد حسابه.`, 'reward']);
        const newBonus = BigInt(settings.rewards.referralNewUserBonusPoints || 0);
        if (newBonus > 0n && deviceOk) await adjustPoints(user.id, newBonus, 'REFERRAL_BONUS', { refType: 'Referrer', refId: user.referredById, note: 'Referral welcome bonus' }, tx);
      }
      await referral.qualifyInviteForReferee(tx, user.id, cfg);
    }

    const fresh = await tx.user.findUnique({ where: { id: user.id } });
    await tx.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date(), lastIp: ip || null } });
    const tokens = await issueTokens(fresh, tx);
    return { user: fresh, tokens, bonusGranted };
  }, { timeout: 20000, maxWait: 10000 });

  for (const n of notifications) { try { await notify(...n); } catch (_) { /* best effort */ } }
  return { user: result.user, tokens: result.tokens, welcomeBonus: result.bonusGranted.toString() };
}

async function resendVerification({ email, emailRaw, ip }) {
  email = norm(email);
  const user = await findUserByEmail(prisma, email, emailRaw);
  // generic answer for unknown / already verified accounts (no enumeration)
  if (!user || user.deletedAt || user.emailVerified) return { resendAfterSeconds: otp.COOLDOWN_SECONDS, expiresInMinutes: otp.ttlMinutes() };
  return sendVerification(user, ip);
}

/** Called by login after the password is correct but the e-mail is not verified. */
async function loginBlockedByVerification(user, ip) {
  let info = { resendAfterSeconds: otp.COOLDOWN_SECONDS, expiresInMinutes: otp.ttlMinutes() };
  try { info = await sendVerification(user, ip); } catch (e) { /* cooldown / mail failure: the app can use resend later */ }
  return new AppError('يجب تأكيد بريدك الإلكتروني أولاً. أرسلنا لك رمزاً جديداً.', 403, 'EMAIL_NOT_VERIFIED').withData({ email: user.email, ...info });
}

/* ------------------------------------------------------------------ sessions & passwords */

async function revokeAllSessions(client, userId) {
  await client.user.update({ where: { id: userId }, data: { sessionVersion: { increment: 1 } } });
  await client.refreshToken.updateMany({ where: { userId, revoked: false }, data: { revoked: true } });
}

async function changePassword(userId, currentPassword, newPassword) {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user || user.deletedAt) throw new AppError('User not found', 404, 'USER_NOT_FOUND');
  if (!(await bcrypt.compare(String(currentPassword || ''), user.password))) throw new AppError('كلمة المرور الحالية غير صحيحة.', 400, 'PASSWORD_WRONG');
  if (String(newPassword).length < 8 || String(newPassword).length > 64) throw new AppError('كلمة المرور الجديدة يجب أن تكون 8-64 حرفاً.', 400, 'PASSWORD_WEAK');
  if (await bcrypt.compare(String(newPassword), user.password)) throw new AppError('كلمة المرور الجديدة يجب أن تختلف عن الحالية.', 400, 'PASSWORD_SAME');
  const hash = await bcrypt.hash(String(newPassword), env.BCRYPT_ROUNDS);
  await prisma.$transaction(async (tx) => {
    await tx.user.update({ where: { id: userId }, data: { password: hash, authProvider: 'PASSWORD' } });
    await revokeAllSessions(tx, userId);
    await tx.passwordResetToken.updateMany({ where: { userId, status: 'PENDING' }, data: { status: 'EXPIRED', usedAt: new Date() } });
  });
  return { sessionsRevoked: true };
}

/* ------------------------------------------------------------------ deletion */

async function requestDeletion(userId, ip) {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user || user.deletedAt) throw new AppError('User not found', 404, 'USER_NOT_FOUND');
  if (user.role !== 'USER') throw new AppError('لا يمكن حذف حساب إداري من التطبيق. تواصل مع المالك.', 403, 'ADMIN_ACCOUNT');
  const issued = await otp.issue(user.id, 'DELETE_ACCOUNT', { ip });
  try { await sendCodeMail('DELETE_ACCOUNT', user.email, issued.code, issued.expiresInMinutes, { userId: user.id, refType: 'EmailOtp' }); } catch (e) {
    await prisma.emailOtp.deleteMany({ where: { userId, purpose: 'DELETE_ACCOUNT', consumedAt: null } });
    throw e;
  }
  return { expiresInMinutes: issued.expiresInMinutes, resendAfterSeconds: issued.resendAfterSeconds, requiresPassword: user.authProvider === 'PASSWORD' };
}

/**
 * Permanent deletion = erase every personal datum and free the e-mail, while keeping the anonymised
 * ledger rows (points, purchases, tasks) so accounting and other users' histories stay consistent.
 */
async function confirmDeletion(userId, { code, password }) {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user || user.deletedAt) throw new AppError('User not found', 404, 'USER_NOT_FOUND');
  if (user.role !== 'USER') throw new AppError('لا يمكن حذف حساب إداري من التطبيق.', 403, 'ADMIN_ACCOUNT');
  if (user.authProvider === 'PASSWORD' && !(await bcrypt.compare(String(password || ''), user.password))) {
    throw new AppError('كلمة المرور غير صحيحة.', 400, 'PASSWORD_WRONG');
  }
  await otp.verify(user.id, 'DELETE_ACCOUNT', code);
  return anonymise(userId, 'Account deleted by owner');
}

/**
 * Erases every personal datum and frees the e-mail; ledger / purchases / admin logs stay (anonymised).
 * Used by the owner's own deletion and by a Super Admin deletion from the panel.
 */
async function anonymise(userId, note) {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user || user.deletedAt) throw new AppError('User not found', 404, 'USER_NOT_FOUND');
  const tomb = `deleted+${user.id}@deleted.tikboz.invalid`;
  const randomHash = await bcrypt.hash(crypto.randomBytes(32).toString('hex'), 4);
  await prisma.$transaction(async (tx) => {
    await referral.lockUser(tx, userId);
    const fresh = await tx.user.findUnique({ where: { id: userId } });
    if (fresh.points > 0n) await adjustPoints(userId, -BigInt(fresh.points), 'ADMIN_DEDUCT', { note, kind: 'ACCOUNT_DELETED' }, tx);
    await tx.campaign.updateMany({ where: { ownerId: userId, status: { in: ['PENDING', 'ACTIVE', 'PAUSED'] } }, data: { status: 'CANCELLED' } });
    await tx.refreshToken.deleteMany({ where: { userId } });
    await tx.deviceToken.deleteMany({ where: { userId } });
    await tx.notification.deleteMany({ where: { userId } });
    await tx.passwordResetToken.deleteMany({ where: { userId } });
    await tx.emailOtp.deleteMany({ where: { userId } });
    await tx.adImpression.deleteMany({ where: { userId } });
    await tx.rewardSession.deleteMany({ where: { userId } });
    await tx.dailyUsage.deleteMany({ where: { userId } });
    await tx.user.update({
      where: { id: userId },
      data: {
        email: tomb, name: 'Deleted user', password: randomHash, avatarUrl: null, gender: null, countryCode: null,
        status: 'BANNED', banReason: 'ACCOUNT_DELETED', deletedAt: new Date(), fcmToken: null, lastIp: null, signupIp: null,
        referralCode: `DEL${randomCode(9)}`, adminPermissions: null, vipProUntil: null, vipPlanKey: null,
        sessionVersion: { increment: 1 }, freezeUntil: null,
      },
    });
  }, { timeout: 30000, maxWait: 10000 });
  return { deleted: true };
}

module.exports = {
  signup, verifyEmail, resendVerification, loginBlockedByVerification, changePassword,
  requestDeletion, confirmDeletion, anonymise, revokeAllSessions, sendVerification,
};
