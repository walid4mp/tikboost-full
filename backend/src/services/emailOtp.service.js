/**
 * E-mail one-time codes (account verification, account deletion).
 *  - 6 digits from a CSPRNG, stored only as an HMAC (never in clear text, never logged)
 *  - expiry (EMAIL_OTP_TTL_MIN), max 5 wrong attempts, 60 s resend cool-down, max 5 sends / hour
 *  - single use: consumption is an atomic conditional UPDATE
 */
const crypto = require('crypto');
const prisma = require('../config/db');
const env = require('../config/env');
const { AppError } = require('../utils/errors');

const MAX_ATTEMPTS = 5;
const COOLDOWN_SECONDS = 60;
const MAX_SENDS_PER_HOUR = 5;

const ttlMinutes = () => Math.max(1, Math.min(env.EMAIL_OTP_TTL_MIN || 10, 60));

function generateCode() {
  return String(crypto.randomInt(0, 1000000)).padStart(6, '0');
}

function otpKey() {
  return crypto.createHash('sha256').update(`otp|${env.RESET_OTP_ENCRYPTION_KEY || env.JWT_ACCESS_SECRET}`).digest();
}

function hashCode(userId, purpose, code) {
  return crypto.createHmac('sha256', otpKey()).update(`${userId}:${purpose}:${String(code).trim()}`).digest('hex');
}

function safeEqualHex(a, b) {
  const x = Buffer.from(String(a), 'hex');
  const y = Buffer.from(String(b), 'hex');
  return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y);
}

/** Pure rate-limit decision. `sentTimes` = createdAt (ms) of previous codes for this user+purpose. */
function resendDecision(sentTimes, nowMs, cooldown = COOLDOWN_SECONDS, perHour = MAX_SENDS_PER_HOUR) {
  const last = sentTimes.length ? Math.max(...sentTimes) : null;
  if (last != null && nowMs - last < cooldown * 1000) {
    return { ok: false, code: 'RESEND_COOLDOWN', retryAfterSeconds: Math.ceil((cooldown * 1000 - (nowMs - last)) / 1000) };
  }
  const lastHour = sentTimes.filter((t) => nowMs - t < 3600 * 1000).sort((a, b) => a - b);
  if (lastHour.length >= perHour) {
    return { ok: false, code: 'RESEND_LIMIT', retryAfterSeconds: Math.ceil((3600 * 1000 - (nowMs - lastHour[0])) / 1000) };
  }
  return { ok: true };
}

/** Creates a fresh code (superseding older ones). Returns the clear code ONLY so the caller can e-mail it. */
async function issue(userId, purpose, { ip = null } = {}) {
  const now = Date.now();
  const since = new Date(now - 3600 * 1000);
  const recent = await prisma.emailOtp.findMany({
    where: { userId, purpose, createdAt: { gt: since } },
    select: { createdAt: true },
  });
  const d = resendDecision(recent.map((r) => r.createdAt.getTime()), now);
  if (!d.ok) {
    throw new AppError(
      d.code === 'RESEND_COOLDOWN'
        ? `انتظر ${d.retryAfterSeconds} ثانية قبل طلب رمز جديد.`
        : 'تجاوزت الحد المسموح لإرسال الرموز. حاول لاحقاً.',
      429, d.code, undefined,
    ).withData({ retryAfterSeconds: d.retryAfterSeconds });
  }
  const code = generateCode();
  await prisma.$transaction([
    prisma.emailOtp.updateMany({ where: { userId, purpose, consumedAt: null }, data: { consumedAt: new Date() } }),
    prisma.emailOtp.create({
      data: { userId, purpose, codeHash: hashCode(userId, purpose, code), expiresAt: new Date(now + ttlMinutes() * 60000), requestIp: ip },
    }),
  ]);
  return { code, expiresInMinutes: ttlMinutes(), resendAfterSeconds: COOLDOWN_SECONDS };
}

/** Throws AppError(CODE_INVALID | CODE_EXPIRED | CODE_LOCKED). Resolves when the code was valid and is now consumed. */
async function verify(userId, purpose, rawCode) {
  const code = String(rawCode || '').trim();
  const rec = await prisma.emailOtp.findFirst({
    where: { userId, purpose, consumedAt: null },
    orderBy: { createdAt: 'desc' },
  });
  if (!rec || rec.expiresAt <= new Date()) throw new AppError('انتهت صلاحية الرمز. اطلب رمزاً جديداً.', 400, 'CODE_EXPIRED');
  if (rec.attempts >= MAX_ATTEMPTS) throw new AppError('تم قفل الرمز بعد محاولات خاطئة كثيرة. اطلب رمزاً جديداً.', 429, 'CODE_LOCKED');

  if (!/^\d{6}$/.test(code) || !safeEqualHex(hashCode(userId, purpose, code), rec.codeHash)) {
    const upd = await prisma.emailOtp.update({ where: { id: rec.id }, data: { attempts: { increment: 1 } } });
    if (upd.attempts >= MAX_ATTEMPTS) throw new AppError('تم قفل الرمز بعد محاولات خاطئة كثيرة. اطلب رمزاً جديداً.', 429, 'CODE_LOCKED');
    throw new AppError(`الرمز غير صحيح. المحاولات المتبقية: ${MAX_ATTEMPTS - upd.attempts}`, 400, 'CODE_INVALID');
  }
  const done = await prisma.emailOtp.updateMany({ where: { id: rec.id, consumedAt: null }, data: { consumedAt: new Date() } });
  if (done.count !== 1) throw new AppError('الرمز مستخدم بالفعل.', 400, 'CODE_INVALID');
  return true;
}

module.exports = { issue, verify, generateCode, hashCode, safeEqualHex, resendDecision, ttlMinutes, MAX_ATTEMPTS, COOLDOWN_SECONDS, MAX_SENDS_PER_HOUR };
