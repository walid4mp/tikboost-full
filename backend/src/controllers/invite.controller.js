/**
 * Public referral landing page (v1.8). The referral link used to be `<API>/?ref=CODE`, and `/` redirects to the admin
 * panel: an invited friend landed on the admin login page and the code was lost. Now `/invite/CODE` shows the code and
 * sends the friend to Google Play with the code in the install referrer.
 */
const { getSettings } = require('../services/appSettings.service');
const { PLAY_URL } = require('../services/settingsV16');

const CODE_RE = /^[A-Z0-9]{4,32}$/;
const esc = (v) => String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** Google Play link carrying the referral code (read by the Play Install Referrer API). */
function playLinkFor(code, base = PLAY_URL) {
  let url;
  try { url = new URL(base); } catch (_) { url = new URL(PLAY_URL); }
  if (url.hostname !== 'play.google.com') url = new URL(PLAY_URL);
  url.searchParams.set('referrer', `ref=${code}`);
  return url.toString();
}

function page(code, playUrl) {
  return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>دعوة إلى TIKBOZ</title><meta name="robots" content="noindex">
<style>body{margin:0;font-family:system-ui,-apple-system,"Segoe UI",Tahoma,sans-serif;background:#0b0d17;color:#fff;display:flex;min-height:100vh;align-items:center;justify-content:center}
main{max-width:420px;padding:28px;text-align:center}h1{font-size:26px;margin:0 0 8px}p{color:#cbd5e1;line-height:1.7}
.code{font-size:34px;letter-spacing:6px;font-weight:800;background:#151a2e;border:1px dashed #7c4dff;border-radius:14px;padding:14px;margin:18px 0;user-select:all;direction:ltr}
a.btn{display:inline-block;background:#ff3b5c;color:#fff;text-decoration:none;font-weight:800;padding:14px 22px;border-radius:14px}
small{display:block;margin-top:18px;color:#94a3b8}</style></head>
<body><main><h1>صديقك يدعوك إلى TIKBOZ 🎉</h1>
<p>ثبّت التطبيق من Google Play، ثم أدخل رمز الدعوة عند إنشاء حسابك.</p>
<div class="code">${esc(code)}</div>
<a class="btn" href="${esc(playUrl)}" rel="noopener">تحميل TIKBOZ من Google Play</a>
<small>Your friend invited you to TIKBOZ — enter this code when you sign up. · Votre ami vous invite sur TIKBOZ — saisissez ce code à l’inscription.</small>
</main></body></html>`;
}

async function landing(req, res) {
  const code = String(req.params.code || '').trim().toUpperCase();
  if (!CODE_RE.test(code)) return res.status(404).type('text/plain').send('Invalid invitation link');
  let base = PLAY_URL;
  try { const s = await getSettings(); base = s.app && /play\.google\.com/.test(String(s.app.downloadUrl || '')) ? s.app.downloadUrl : PLAY_URL; } catch (_) { /* default */ }
  res.set('Cache-Control', 'public, max-age=300');
  return res.type('html').send(page(code, playLinkFor(code, base)));
}

/** `/?ref=CODE` (links shared by older app versions) -> the landing page; plain `/` still opens the admin panel. */
function root(req, res) {
  const code = String(req.query.ref || '').trim().toUpperCase();
  if (CODE_RE.test(code)) return res.redirect(302, `/invite/${code}`);
  return res.redirect('/admin/');
}

module.exports = { landing, root, playLinkFor, CODE_RE };
