/**
 * HTTPS-first mailer with SMTP fallback.
 *
 * Root cause of the previous EMAIL_SEND_FAILED on Render free tier:
 *   Render's free egress cannot reliably open outbound TCP to smtp.gmail.com
 *   (:465 / :587). Repeated fixes at the DNS/IPv4/family layer never solved it
 *   because the block is at the network layer, not the resolver. This module
 *   therefore sends via HTTPS to a transactional provider (Resend by default,
 *   Brevo/Mailgun optional). SMTP is kept only as an explicit fallback for
 *   environments that do allow outbound 25/465/587.
 *
 * Security invariants:
 *   - EMAIL_API_KEY / SMTP_PASSWORD are NEVER logged.
 *   - OTP code is NEVER logged. Only pass-through to the provider.
 *   - Failures throw with a machine-readable `code` — the controller maps them
 *     to a 503 response and deletes the just-created reset token so retries
 *     stay clean.
 */

const env = require('../config/env');

let providerLabel = null;
let providerReady = false;
let providerConfig = null;

function redact(value) {
  if (!value) return '(unset)';
  const s = String(value);
  if (s.length <= 6) return '***';
  return `${s.slice(0, 2)}***${s.slice(-2)} (len=${s.length})`;
}

async function httpPostJson(url, headers, body, timeoutMs = 15000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch (_) { /* keep text */ }
    return { ok: res.ok, status: res.status, text, json };
  } finally {
    clearTimeout(timer);
  }
}

async function httpPostForm(url, headers, form, timeoutMs = 15000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const body = new URLSearchParams();
    for (const [k, v] of Object.entries(form)) body.append(k, v);
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers },
      body: body.toString(),
      signal: controller.signal,
    });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch (_) { /* keep text */ }
    return { ok: res.ok, status: res.status, text, json };
  } finally {
    clearTimeout(timer);
  }
}

async function initMailer() {
  providerLabel = null;
  providerReady = false;
  providerConfig = null;

  const provider = (env.EMAIL_PROVIDER || 'resend').toLowerCase();

  if (provider === 'resend') {
    if (!env.EMAIL_API_KEY) {
      console.warn('[mailer] provider=resend but EMAIL_API_KEY is empty — password reset will fail (503).');
      providerLabel = 'resend';
      return;
    }
    providerLabel = 'resend';
    providerReady = true;
    providerConfig = { endpoint: 'https://api.resend.com/emails' };
    console.log(`[mailer] provider=resend from=${env.MAIL_FROM} key=${redact(env.EMAIL_API_KEY)}`);
    return;
  }

  if (provider === 'brevo') {
    if (!env.EMAIL_API_KEY) {
      console.warn('[mailer] provider=brevo but EMAIL_API_KEY is empty — password reset will fail (503).');
      providerLabel = 'brevo';
      return;
    }
    providerLabel = 'brevo';
    providerReady = true;
    providerConfig = { endpoint: 'https://api.brevo.com/v3/smtp/email' };
    console.log(`[mailer] provider=brevo from=${env.MAIL_FROM} key=${redact(env.EMAIL_API_KEY)}`);
    return;
  }

  if (provider === 'mailgun') {
    if (!env.EMAIL_API_KEY || !env.MAILGUN_DOMAIN) {
      console.warn('[mailer] provider=mailgun requires EMAIL_API_KEY and MAILGUN_DOMAIN — password reset will fail (503).');
      providerLabel = 'mailgun';
      return;
    }
    providerLabel = 'mailgun';
    providerReady = true;
    providerConfig = {
      endpoint: `https://api.mailgun.net/v3/${env.MAILGUN_DOMAIN}/messages`,
      auth: 'Basic ' + Buffer.from(`api:${env.EMAIL_API_KEY}`).toString('base64'),
    };
    console.log(`[mailer] provider=mailgun domain=${env.MAILGUN_DOMAIN} from=${env.MAIL_FROM} key=${redact(env.EMAIL_API_KEY)}`);
    return;
  }

  if (provider === 'smtp') {
    // Explicit opt-in only. Kept behind a lazy require so environments without
    // nodemailer installed still work.
    try {
      // eslint-disable-next-line global-require
      const { initSmtp } = require('./smtpTransport');
      const info = await initSmtp();
      providerLabel = 'smtp';
      providerReady = !!info?.ready;
      providerConfig = info || null;
      console.log(`[mailer] provider=smtp host=${env.SMTP_HOST} port=${env.SMTP_PORT} ready=${providerReady}`);
    } catch (err) {
      console.error(`[mailer] SMTP fallback init failed: ${err.code || ''} ${err.message}`);
      providerLabel = 'smtp';
      providerReady = false;
    }
    return;
  }

  console.warn(`[mailer] unknown EMAIL_PROVIDER='${provider}' — password reset will fail (503).`);
  providerLabel = provider;
}

async function verifyEmailProvider() {
  if (!providerLabel) {
    const err = new Error('Email provider not initialised');
    err.code = 'EMAIL_PROVIDER_UNINITIALISED';
    throw err;
  }
  if (!providerReady) {
    const err = new Error(`Email provider "${providerLabel}" is not ready (missing API key or bad config)`);
    err.code = 'EMAIL_PROVIDER_NOT_READY';
    throw err;
  }

  // For HTTPS providers we perform a real, side-effect-free reachability check.
  if (providerLabel === 'resend') {
    // Resend has no dedicated "ping" endpoint; use domains list (GET, cheap, requires auth).
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const res = await fetch('https://api.resend.com/domains', {
        method: 'GET',
        headers: { Authorization: `Bearer ${env.EMAIL_API_KEY}`, Accept: 'application/json' },
        signal: controller.signal,
      });
      if (!res.ok && res.status !== 401) {
        // 401 also proves reachability; only network / 5xx counts as unreachable.
        const body = await res.text().catch(() => '');
        const err = new Error(`Resend reachability check failed: HTTP ${res.status} ${body.slice(0, 200)}`);
        err.code = 'EMAIL_PROVIDER_UNREACHABLE';
        throw err;
      }
      return { provider: 'resend', status: res.status };
    } finally {
      clearTimeout(timer);
    }
  }

  if (providerLabel === 'brevo') {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const res = await fetch('https://api.brevo.com/v3/account', {
        method: 'GET',
        headers: { 'api-key': env.EMAIL_API_KEY, Accept: 'application/json' },
        signal: controller.signal,
      });
      if (!res.ok && res.status !== 401) {
        const body = await res.text().catch(() => '');
        const err = new Error(`Brevo reachability check failed: HTTP ${res.status} ${body.slice(0, 200)}`);
        err.code = 'EMAIL_PROVIDER_UNREACHABLE';
        throw err;
      }
      return { provider: 'brevo', status: res.status };
    } finally {
      clearTimeout(timer);
    }
  }

  if (providerLabel === 'mailgun') {
    return { provider: 'mailgun', status: 'assumed-ok' };
  }

  if (providerLabel === 'smtp') {
    // eslint-disable-next-line global-require
    const { verifySmtp } = require('./smtpTransport');
    const r = await verifySmtp();
    return { provider: 'smtp', ...r };
  }

  const err = new Error(`Unknown provider ${providerLabel}`);
  err.code = 'EMAIL_PROVIDER_UNKNOWN';
  throw err;
}

function parseFrom() {
  const raw = String(env.MAIL_FROM || '');
  const m = raw.match(/^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/);
  return m ? { name: m[1].trim() || 'TIKBOZ Security', email: m[2].trim() } : { name: 'TIKBOZ Security', email: raw.trim() };
}

const escHtml = (v) => String(v).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const LOGO_URL = 'https://whsto.com/assets/img/tikboz-icon-192.png';

/**
 * Branded, bilingual (AR + EN) one-time-code e-mail. `code` is a 6-digit string generated by the server.
 * Layout: logo + title, the code in a large box, validity, security advice, "not you?" warning, footer.
 */
function renderCodeEmail({ titleAr, titleEn, introAr, introEn, code, ttlMin }) {
  const c = escHtml(code);
  const ttl = escHtml(ttlMin);
  const text =
    `${titleAr} — TIKBOZ\n${introAr}\n\n${c}\n\nصالح لمدة ${ttl} دقيقة ويُستخدم مرة واحدة فقط.\n` +
    'لا تشارك هذا الرمز مع أي شخص. فريق TIKBOZ لن يطلبه منك أبداً عبر الهاتف أو الرسائل أو مواقع التواصل.\n' +
    'إن لم تطلب هذا الرمز فتجاهل الرسالة وغيّر كلمة مرورك إن شككت في أي نشاط.\n\n---\n' +
    `${titleEn}\n${introEn}\n\n${c}\n\nValid for ${ttl} minutes, single use. Never share it: TIKBOZ staff will never ask for it.\n` +
    'If you did not request it, ignore this e-mail and change your password if you notice anything unusual.\n\nTIKBOZ by WHSTO · https://whsto.com';
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;background:#0b0d17;padding:24px;font-family:Segoe UI,Tahoma,Arial,sans-serif">
<div style="max-width:500px;margin:auto;background:#151925;border-radius:16px;overflow:hidden;border:1px solid #262c3d">
<div style="padding:18px 24px;background:linear-gradient(135deg,#ff2d6f,#7c4dff 55%,#19d3ff);color:#fff">
<table role="presentation" cellpadding="0" cellspacing="0"><tr><td style="padding-right:12px"><img src="${LOGO_URL}" width="44" height="44" alt="TIKBOZ" style="display:block;border-radius:12px;border:0"></td>
<td style="font-size:24px;font-weight:800;letter-spacing:2px">TIKBOZ<div style="font-size:11px;font-weight:600;letter-spacing:1px;opacity:.85">by WHSTO</div></td></tr></table></div>
<div dir="rtl" style="padding:24px;color:#e8ebf3;text-align:right"><h2 style="margin:0 0 8px;font-size:20px">${escHtml(titleAr)}</h2><p style="margin:0 0 16px;color:#b6bdd0">${escHtml(introAr)}</p>
<div style="font-size:34px;letter-spacing:10px;font-weight:800;text-align:center;background:#0b0d17;border-radius:12px;padding:14px 8px;color:#fff;border:1px dashed #7c4dff" dir="ltr">${c}</div>
<p style="color:#b6bdd0;font-size:14px;margin:14px 0 6px">⏱ صالح لمدة <b>${ttl} دقيقة</b> ويُستخدم <b>مرة واحدة فقط</b>.</p>
<div style="background:#1d2232;border-radius:10px;padding:10px 12px;color:#8a93a8;font-size:13px;line-height:1.7">🔒 لا تشارك هذا الرمز مع أي شخص. فريق TIKBOZ لن يطلبه منك أبداً.<br>⚠️ إن لم تطلب هذا الرمز فتجاهل الرسالة، وغيّر كلمة مرورك إن لاحظت أي نشاط غريب.</div></div>
<div dir="ltr" style="padding:16px 24px 24px;color:#8a93a8;font-size:13px;border-top:1px solid #262c3d"><p style="margin:0 0 8px"><b style="color:#e8ebf3">${escHtml(titleEn)}</b><br>${escHtml(introEn)}<br>Valid for ${ttl} minutes, single use. Never share this code — TIKBOZ staff will never ask for it. If you did not request it, ignore this e-mail.</p>
<p style="margin:0">TIKBOZ by WHSTO · <a href="https://whsto.com" style="color:#19d3ff">whsto.com</a></p></div></div></body></html>`;
  return { text, html };
}

/** Low-level delivery through the configured HTTPS provider (Brevo by default). Never logs the body. */
async function deliver({ to, subject, text, html }) {
  if (!providerReady) {
    const err = new Error(`Email provider "${providerLabel || 'unset'}" is not ready`);
    err.code = 'EMAIL_PROVIDER_NOT_READY';
    throw err;
  }
  const textBody = text;
  const htmlBody = html;
  const toEmail = to;

  if (providerLabel === 'resend') {
    const r = await httpPostJson(
      providerConfig.endpoint,
      { Authorization: `Bearer ${env.EMAIL_API_KEY}` },
      { from: env.MAIL_FROM, to: [toEmail], subject, text: textBody, html: htmlBody },
    );
    if (!r.ok) {
      const err = new Error(`Resend send failed: HTTP ${r.status} ${(r.text || '').slice(0, 200)}`);
      err.code = 'EMAIL_SEND_HTTP_ERROR';
      err.providerStatus = r.status;
      throw err;
    }
    return { delivered: true, provider: 'resend', id: r.json?.id };
  }

  if (providerLabel === 'brevo') {
    const from = parseFrom();
    const r = await httpPostJson(
      providerConfig.endpoint,
      { 'api-key': env.EMAIL_API_KEY },
      {
        sender: { email: from.email, name: from.name },
        to: [{ email: toEmail }],
        subject,
        textContent: textBody,
        htmlContent: htmlBody,
      },
    );
    if (!r.ok) {
      const err = new Error(`Brevo send failed: HTTP ${r.status} ${(r.text || '').slice(0, 200)}`);
      err.code = 'EMAIL_SEND_HTTP_ERROR';
      err.providerStatus = r.status;
      throw err;
    }
    return { delivered: true, provider: 'brevo', id: r.json?.messageId };
  }

  if (providerLabel === 'mailgun') {
    const r = await httpPostForm(
      providerConfig.endpoint,
      { Authorization: providerConfig.auth },
      { from: env.MAIL_FROM, to: toEmail, subject, text: textBody, html: htmlBody },
    );
    if (!r.ok) {
      const err = new Error(`Mailgun send failed: HTTP ${r.status} ${(r.text || '').slice(0, 200)}`);
      err.code = 'EMAIL_SEND_HTTP_ERROR';
      err.providerStatus = r.status;
      throw err;
    }
    return { delivered: true, provider: 'mailgun', id: r.json?.id };
  }

  if (providerLabel === 'smtp') {
    // eslint-disable-next-line global-require
    const { sendSmtp } = require('./smtpTransport');
    return sendSmtp({ to: toEmail, subject, text: textBody, html: htmlBody, from: env.MAIL_FROM });
  }

  const err = new Error(`Unsupported provider ${providerLabel}`);
  err.code = 'EMAIL_PROVIDER_UNKNOWN';
  throw err;
}

/**
 * Maps a delivery error to a stable code an admin can act on. The message is cut and never contains the code.
 *   INVALID_RECIPIENT     the provider rejected the address (e.g. Brevo 400 "email is not valid in to")
 *   PROVIDER_AUTH         API key / sender not accepted (401/403)
 *   PROVIDER_RATE_LIMIT   429
 *   PROVIDER_UNAVAILABLE  5xx, timeout, network
 *   NOT_CONFIGURED        provider not ready (missing key …)
 */
function classifyEmailError(err) {
  const status = Number(err && err.providerStatus) || 0;
  const msg = String((err && err.message) || '');
  let code = 'SEND_FAILED';
  if (err && (err.code === 'EMAIL_PROVIDER_NOT_READY' || err.code === 'EMAIL_PROVIDER_UNKNOWN')) code = 'NOT_CONFIGURED';
  else if (err && err.code === 'EMAIL_INVALID_RECIPIENT') code = 'INVALID_RECIPIENT';
  else if (status === 400 && /not valid|invalid.*(email|to|recipient)|recipient/i.test(msg)) code = 'INVALID_RECIPIENT';
  else if (status === 401 || status === 403) code = 'PROVIDER_AUTH';
  else if (status === 429) code = 'PROVIDER_RATE_LIMIT';
  else if (status >= 500 || /timeout|abort|ECONN|ENOTFOUND|EAI_AGAIN|network/i.test(msg)) code = 'PROVIDER_UNAVAILABLE';
  return { code, message: msg.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+/g, '<address>').slice(0, 300) };
}

let emailLogger = null;
/** Tests or the app can inject a logger; by default the EmailLog table is used (never blocks sending). */
function setEmailLogger(fn) { emailLogger = fn; }
async function recordEmail(entry) {
  try {
    if (!emailLogger) {
      // eslint-disable-next-line global-require
      emailLogger = require('./emailLog.service').record;
    }
    await emailLogger(entry);
  } catch (e) {
    console.warn(`[mailer] e-mail log skipped: ${e.code || ''} ${String(e.message || '').slice(0, 120)}`);
  }
}

/**
 * Sends through deliver() and records the attempt (SENT / FAILED / SKIPPED) WITHOUT the code or the full address.
 * Throws on failure (callers must not pretend success). meta: { userId, refType, refId }.
 */
async function sendTracked(purpose, toEmail, { subject, text, html }, meta = {}) {
  // eslint-disable-next-line global-require
  const addr = require('../utils/emailAddress');
  const base = {
    userId: meta.userId || null, purpose, toMasked: addr.maskEmail(toEmail), toHash: addr.hashEmail(toEmail),
    provider: providerLabel || 'unset', refType: meta.refType || null, refId: meta.refId || null,
  };
  const rcpt = addr.deliverableRecipient(toEmail);
  if (!rcpt.to) {
    await recordEmail({ ...base, status: 'SKIPPED', errorCode: 'INVALID_RECIPIENT',
      errorMessage: 'Stored address is not a valid plain e-mail address (invisible marks, Arabic digits/letters or bad format). Correct it from the admin panel.' });
    const err = new Error('Recipient address is not deliverable');
    err.code = 'EMAIL_INVALID_RECIPIENT';
    err.emailErrorCode = 'INVALID_RECIPIENT';
    throw err;
  }
  try {
    const r = await deliver({ to: rcpt.to, subject, text, html });
    await recordEmail({ ...base, status: 'SENT', providerMessageId: r && r.id ? String(r.id).slice(0, 200) : null,
      errorMessage: rcpt.cleaned ? 'Invisible characters were removed from the stored address before sending.' : null });
    return r;
  } catch (err) {
    const c = classifyEmailError(err);
    await recordEmail({ ...base, status: 'FAILED', errorCode: c.code, errorMessage: c.message });
    err.emailErrorCode = c.code;
    throw err;
  }
}

/** Provider state for the admin "e-mail settings" screen (no secret is ever returned). */
function providerStatus() {
  const from = parseFrom();
  return { provider: providerLabel || 'unset', ready: !!providerReady, fromName: from.name, fromEmail: from.email };
}

/** Sends a 6-digit password reset code. The caller hashes/stores the code; it is never logged here. */
async function sendPasswordResetCode(toEmail, code, ttlMin, meta = {}) {
  const { text, html } = renderCodeEmail({
    titleAr: 'إعادة تعيين كلمة المرور', titleEn: 'Password reset',
    introAr: 'استخدم هذا الرمز لإعادة تعيين كلمة مرور حسابك في TIKBOZ:',
    introEn: 'Use this code to reset your TIKBOZ password:',
    code, ttlMin,
  });
  return sendTracked('PASSWORD_RESET', toEmail, { subject: 'TIKBOZ — رمز إعادة تعيين كلمة المرور / Password reset code', text, html }, meta);
}

async function sendVerificationCode(toEmail, code, ttlMin, meta = {}) {
  const { text, html } = renderCodeEmail({
    titleAr: 'تأكيد البريد الإلكتروني', titleEn: 'Verify your e-mail',
    introAr: 'مرحباً بك في TIKBOZ! أدخل هذا الرمز في التطبيق لتأكيد بريدك وتفعيل حسابك:',
    introEn: 'Welcome to TIKBOZ! Enter this code in the app to verify your e-mail and activate your account:',
    code, ttlMin,
  });
  return sendTracked('VERIFY_EMAIL', toEmail, { subject: 'TIKBOZ — رمز تأكيد البريد / Verification code', text, html }, meta);
}

async function sendAccountDeletionCode(toEmail, code, ttlMin, meta = {}) {
  const { text, html } = renderCodeEmail({
    titleAr: 'تأكيد حذف الحساب', titleEn: 'Confirm account deletion',
    introAr: 'طلبتَ حذف حسابك نهائياً. أدخل هذا الرمز لتأكيد الحذف. هذا الإجراء لا يمكن التراجع عنه:',
    introEn: 'You asked to permanently delete your account. Enter this code to confirm. This cannot be undone:',
    code, ttlMin,
  });
  return sendTracked('DELETE_ACCOUNT', toEmail, { subject: 'TIKBOZ — تأكيد حذف الحساب / Account deletion code', text, html }, meta);
}

/** Admin "send a test e-mail" (no code inside; proves the provider + sender + recipient end to end). */
async function sendTestEmail(toEmail, meta = {}) {
  const when = new Date().toISOString().replace('T', ' ').slice(0, 16);
  const text = `رسالة اختبار من لوحة إدارة TIKBOZ (${when} UTC). إن وصلتك فإعدادات البريد تعمل.\n\nTest e-mail from the TIKBOZ admin panel (${when} UTC). If you received it, e-mail delivery works.\n\nTIKBOZ by WHSTO`;
  const html = `<!doctype html><html><body style="font-family:Segoe UI,Tahoma,Arial,sans-serif;background:#0b0d17;padding:24px"><div style="max-width:480px;margin:auto;background:#151925;border-radius:16px;padding:24px;color:#e8ebf3;border:1px solid #262c3d"><img src="${LOGO_URL}" width="44" height="44" alt="TIKBOZ" style="border-radius:12px"><h2 dir="rtl" style="text-align:right">رسالة اختبار ✅</h2><p dir="rtl" style="text-align:right;color:#b6bdd0">أُرسلت من لوحة إدارة TIKBOZ (${escHtml(when)} UTC). وصول هذه الرسالة يعني أن إعدادات البريد تعمل.</p><p style="color:#8a93a8">Test e-mail from the TIKBOZ admin panel. If you received it, e-mail delivery works.</p><p style="color:#8a93a8;font-size:12px">TIKBOZ by WHSTO</p></div></body></html>`;
  return sendTracked('TEST', toEmail, { subject: 'TIKBOZ — رسالة اختبار / Test e-mail', text, html }, meta);
}

// Backwards compatibility for older token-based flow (unused by controller now).
async function sendPasswordReset(toEmail, resetUrl) {
  return sendPasswordResetCode(toEmail, resetUrl, 15);
}

// Also expose the old name so server.js keeps working during rollout.
async function verifySmtpConnection() {
  return verifyEmailProvider();
}

module.exports = {
  initMailer,
  verifyEmailProvider,
  verifySmtpConnection,
  sendPasswordResetCode,
  sendVerificationCode,
  sendAccountDeletionCode,
  sendPasswordReset,
  sendTestEmail,
  sendTracked,
  classifyEmailError,
  setEmailLogger,
  providerStatus,
  deliver,
  renderCodeEmail,
  parseFrom,
  _internals: {
    get providerLabel() { return providerLabel; },
    get providerReady() { return providerReady; },
  },
};
