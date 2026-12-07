/**
 * TIKBOZ — LIVE end-to-end e-mail check against the production API (run by .github/workflows/live-email-check.yml).
 *
 * Uses a throw-away mailbox on mail.tm (a real mail server that receives over SMTP), so the check proves that the
 * messages really ARRIVE in an inbox, not only that Brevo accepted them:
 *   1. sign up a clearly named QA account  -> the verification e-mail must arrive -> verify
 *   2. forgot password                     -> the reset e-mail must arrive       -> reset with the code
 *   3. the same code a second time         -> refused (single use)
 *   4. old password refused / new password accepted
 *   5. clean-up: the QA account is deleted through the normal deletion flow (third e-mail, also checked)
 * Codes and passwords are never printed (the repository is public); only PASS / FAIL, timings and subjects.
 */
const API = (process.env.TIKBOZ_API || 'https://tikboost-api-v2.onrender.com/api').replace(/\/+$/, '');
const MAIL_PROVIDERS = ['https://api.mail.tm', 'https://api.mail.gw']; // same API (throw-away inboxes)
const results = [];
const t0 = Date.now();
const step = (name, ok, info = '') => { results.push({ name, ok, info }); console.log(`${ok ? 'PASS' : 'FAIL'} | ${name}${info ? ` | ${info}` : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rnd = (n) => [...crypto.getRandomValues(new Uint8Array(n))].map((b) => (b % 36).toString(36)).join('');

async function json(url, { method = 'GET', body, token, headers = {} } = {}) {
  const res = await fetch(url, { method, headers: { 'content-type': 'application/json', accept: 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
  let data = null;
  try { data = await res.json(); } catch (_) { data = null; }
  return { status: res.status, data };
}

// API Platform answers either a plain array (Accept: application/json) or a hydra collection.
const members = (data) => (Array.isArray(data) ? data : (data && (data['hydra:member'] || data.member)) || []);

async function mailbox() {
  const errors = [];
  for (const base of MAIL_PROVIDERS) {
    try {
      const domains = await json(`${base}/domains`);
      const domain = members(domains.data).find((d) => d && d.domain && d.isActive !== false);
      if (!domain) { errors.push(`${base}: domains HTTP ${domains.status}`); continue; }
      const address = `tikboz-qa-${rnd(10)}@${domain.domain}`;
      const password = `Qa-${rnd(16)}!`;
      const acc = await json(`${base}/accounts`, { method: 'POST', body: { address, password } });
      if (acc.status >= 300) { errors.push(`${base}: account HTTP ${acc.status}`); continue; }
      const tok = await json(`${base}/token`, { method: 'POST', body: { address, password } });
      if (!tok.data || !tok.data.token) { errors.push(`${base}: token HTTP ${tok.status}`); continue; }
      return { base, address, token: tok.data.token };
    } catch (e) { errors.push(`${base}: ${e.message}`); }
  }
  throw new Error(`no throw-away inbox available (${errors.join(' | ')})`);
}

/** Waits for a NEW message whose subject matches, returns { code, subject, from, seconds }. */
async function waitForCode(box, subjectRe, seen, timeoutMs = 240000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const r = await json(`${box.base}/messages`, { token: box.token });
    const items = members(r.data);
    for (const m of items) {
      if (seen.has(m.id) || !subjectRe.test(m.subject || '')) continue;
      seen.add(m.id);
      const full = await json(`${box.base}/messages/${m.id}`, { token: box.token });
      const html = full.data && full.data.html;
      const text = `${(full.data && full.data.text) || ''}\n${Array.isArray(html) ? html.join('\n') : (html || '')}`;
      const code = (text.match(/\b(\d{6})\b/) || [])[1] || null;
      return { code, subject: m.subject, from: m.from && m.from.address, seconds: Math.round((Date.now() - start) / 1000), spam: false };
    }
    await sleep(5000);
  }
  return null;
}

(async () => {
  // wake the (free) Render instance first
  for (let i = 0; i < 12; i += 1) {
    const h = await fetch(API.replace(/\/api$/, '/health')).catch(() => null);
    if (h && h.ok) break;
    await sleep(10000);
  }
  const state = await json(`${API}/app/state?build=13`);
  step('production API is v1.6 (GET /app/state)', state.status === 200 && state.data && !!state.data.update, `HTTP ${state.status}`);

  const box = await mailbox();
  step('throw-away mailbox created', true, `${box.base.replace('https://api.', '')} • ${box.address.replace(/^(.{12}).*@/, '$1…@')}`);
  const seen = new Set();
  const password = `Qa-${rnd(12)}A1!`;
  const newPassword = `Qa-${rnd(12)}B2!`;
  const deviceId = `qa-live-${rnd(32)}`;

  const su = await json(`${API}/auth/register`, { method: 'POST', body: { email: box.address, password, name: 'TIKBOZ QA (automated test)', deviceId, clientFeatures: ['email-otp'] } });
  step('signup accepted (201, no session before verification)', su.status === 201 && su.data && su.data.needsVerification === true, `HTTP ${su.status} ${su.data && su.data.code ? su.data.code : ''}`);
  if (su.status !== 201) return finish();

  const ver = await waitForCode(box, /Verification|تأكيد/i, seen);
  step('verification e-mail ARRIVED in the inbox', !!(ver && ver.code), ver ? `${ver.seconds}s • "${ver.subject}" • from ${ver.from}` : 'not received within 4 min');
  if (!ver || !ver.code) return finish();
  const v = await json(`${API}/auth/verify-email`, { method: 'POST', body: { email: box.address, code: ver.code, deviceId } });
  step('e-mail verified with the received code', v.status === 200 && !!(v.data && v.data.accessToken), `HTTP ${v.status}`);

  const fg = await json(`${API}/auth/forgot`, { method: 'POST', body: { email: box.address } });
  step('forgot password accepted', fg.status === 200 && fg.data && fg.data.success === true, `HTTP ${fg.status} ${fg.data && fg.data.code ? fg.data.code : ''}`);
  const rs = await waitForCode(box, /Password reset|إعادة تعيين/i, seen);
  step('password-reset e-mail ARRIVED in the inbox', !!(rs && rs.code), rs ? `${rs.seconds}s • "${rs.subject}" • from ${rs.from}` : 'not received within 4 min');
  if (rs && rs.code) {
    const wrong = rs.code === '000000' ? '111111' : '000000';
    const w = await json(`${API}/auth/reset`, { method: 'POST', body: { email: box.address, code: wrong, newPassword, confirmPassword: newPassword } });
    step('a wrong code is refused', w.status === 400, `HTTP ${w.status} ${w.data && w.data.code}`);
    const r = await json(`${API}/auth/reset`, { method: 'POST', body: { email: box.address, code: rs.code, newPassword, confirmPassword: newPassword } });
    step('password reset with the received code', r.status === 200, `HTTP ${r.status}`);
    const again = await json(`${API}/auth/reset`, { method: 'POST', body: { email: box.address, code: rs.code, newPassword: `${newPassword}x`, confirmPassword: `${newPassword}x` } });
    step('the same code cannot be used twice', again.status === 400, `HTTP ${again.status}`);
    const oldLogin = await json(`${API}/auth/login`, { method: 'POST', body: { email: box.address, password, deviceId } });
    step('old password refused after the reset', oldLogin.status === 401, `HTTP ${oldLogin.status}`);
    const newLogin = await json(`${API}/auth/login`, { method: 'POST', body: { email: box.address, password: newPassword, deviceId } });
    step('new password accepted', newLogin.status === 200 && !!(newLogin.data && newLogin.data.accessToken), `HTTP ${newLogin.status}`);
    // clean-up: delete the QA account through the normal flow (one more real e-mail)
    if (newLogin.data && newLogin.data.accessToken) {
      const token = newLogin.data.accessToken;
      const dr = await json(`${API}/user/delete-account/request`, { method: 'POST', token });
      const dc = dr.status === 200 ? await waitForCode(box, /deletion|حذف/i, seen) : null;
      step('account-deletion e-mail ARRIVED (clean-up)', !!(dc && dc.code), dc ? `${dc.seconds}s` : `request HTTP ${dr.status}`);
      if (dc && dc.code) {
        const del = await json(`${API}/user/delete-account`, { method: 'POST', token, body: { code: dc.code, password: newPassword } });
        step('QA account deleted (anonymised)', del.status === 200, `HTTP ${del.status}`);
      }
    }
  }
  return finish();
})().catch((e) => { step('unexpected error', false, e.message); finish(); });

function finish() {
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\nSUMMARY ${failed === 0 ? 'ALL PASSED' : `${failed} FAILED`} in ${Math.round((Date.now() - t0) / 1000)}s`);
  process.exitCode = failed === 0 ? 0 : 1;
}
