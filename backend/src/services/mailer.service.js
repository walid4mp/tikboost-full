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

/** Branded, bilingual (AR + EN) one-time-code e-mail. `code` is a 6-digit string generated by the server. */
function renderCodeEmail({ titleAr, titleEn, introAr, introEn, code, ttlMin }) {
  const c = escHtml(code);
  const text =
    `${titleAr} — TIKBOZ\n${introAr}\n\n${c}\n\nصالح لمدة ${ttlMin} دقيقة ويُستخدم مرة واحدة فقط. لا تشاركه مع أي شخص.\n` +
    `إن لم تطلب هذا الرمز فتجاهل الرسالة.\n\n---\n${titleEn}\n${introEn}\n\n${c}\n\nValid for ${ttlMin} minutes, single use. Never share it. If you did not request it, ignore this e-mail.\n\nTIKBOZ by WHSTO`;
  const html = `<!doctype html><html><body style="margin:0;background:#0b0d17;padding:24px;font-family:Segoe UI,Tahoma,Arial,sans-serif">
<div style="max-width:480px;margin:auto;background:#151925;border-radius:16px;overflow:hidden;border:1px solid #262c3d">
<div style="padding:20px 24px;background:linear-gradient(135deg,#ff2d6f,#7c4dff 55%,#19d3ff);color:#fff;font-size:24px;font-weight:800;letter-spacing:2px">TIKBOZ</div>
<div dir="rtl" style="padding:24px;color:#e8ebf3;text-align:right"><h2 style="margin:0 0 8px;font-size:20px">${escHtml(titleAr)}</h2><p style="margin:0 0 16px;color:#b6bdd0">${escHtml(introAr)}</p>
<div style="font-size:34px;letter-spacing:10px;font-weight:800;text-align:center;background:#0b0d17;border-radius:12px;padding:14px 8px;color:#fff" dir="ltr">${c}</div>
<p style="color:#8a93a8;font-size:13px">صالح لمدة ${ttlMin} دقيقة ويُستخدم مرة واحدة فقط. لا تشاركه مع أي شخص. إن لم تطلب هذا الرمز فتجاهل الرسالة.</p></div>
<div dir="ltr" style="padding:0 24px 24px;color:#8a93a8;font-size:13px;border-top:1px solid #262c3d"><p><b style="color:#e8ebf3">${escHtml(titleEn)}</b><br>${escHtml(introEn)}<br>Valid for ${ttlMin} minutes, single use. Never share this code. If you did not request it, ignore this e-mail.</p>
<p style="margin:0">TIKBOZ by WHSTO · security@whsto.com</p></div></div></body></html>`;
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

/** Sends a 6-digit password reset code. The caller hashes/stores the code; it is never logged here. */
async function sendPasswordResetCode(toEmail, code, ttlMin) {
  const { text, html } = renderCodeEmail({
    titleAr: 'إعادة تعيين كلمة المرور', titleEn: 'Password reset',
    introAr: 'استخدم هذا الرمز لإعادة تعيين كلمة مرور حسابك في TIKBOZ:',
    introEn: 'Use this code to reset your TIKBOZ password:',
    code, ttlMin,
  });
  return deliver({ to: toEmail, subject: 'TIKBOZ — رمز إعادة تعيين كلمة المرور / Password reset code', text, html });
}

async function sendVerificationCode(toEmail, code, ttlMin) {
  const { text, html } = renderCodeEmail({
    titleAr: 'تأكيد البريد الإلكتروني', titleEn: 'Verify your e-mail',
    introAr: 'مرحباً بك في TIKBOZ! أدخل هذا الرمز في التطبيق لتأكيد بريدك وتفعيل حسابك:',
    introEn: 'Welcome to TIKBOZ! Enter this code in the app to verify your e-mail and activate your account:',
    code, ttlMin,
  });
  return deliver({ to: toEmail, subject: 'TIKBOZ — رمز تأكيد البريد / Verification code', text, html });
}

async function sendAccountDeletionCode(toEmail, code, ttlMin) {
  const { text, html } = renderCodeEmail({
    titleAr: 'تأكيد حذف الحساب', titleEn: 'Confirm account deletion',
    introAr: 'طلبتَ حذف حسابك نهائياً. أدخل هذا الرمز لتأكيد الحذف. هذا الإجراء لا يمكن التراجع عنه:',
    introEn: 'You asked to permanently delete your account. Enter this code to confirm. This cannot be undone:',
    code, ttlMin,
  });
  return deliver({ to: toEmail, subject: 'TIKBOZ — تأكيد حذف الحساب / Account deletion code', text, html });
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
  deliver,
  renderCodeEmail,
  parseFrom,
  _internals: {
    get providerLabel() { return providerLabel; },
    get providerReady() { return providerReady; },
  },
};
