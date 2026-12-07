/**
 * TIKBOZ — READ-ONLY probe of the two wheels on the production API (run by .github/workflows/wheel-state-probe.yml).
 * It signs up a clearly named QA account with a throw-away inbox, reads what the app receives from
 *   GET /api/referral-wheel   and   GET /api/wheel/prizes
 * prints a summary (state, number and types of prizes, required invites, whether a spin is possible), then deletes the
 * QA account through the normal deletion flow. Nothing is spun, no setting is changed, no code/password is printed.
 */
const API = (process.env.TIKBOZ_API || 'https://tikboost-api-v2.onrender.com/api').replace(/\/+$/, '');
const MAIL_PROVIDERS = ['https://api.mail.tm', 'https://api.mail.gw'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rnd = (n) => [...crypto.getRandomValues(new Uint8Array(n))].map((b) => (b % 36).toString(36)).join('');
const log = (...a) => console.log(...a);

async function json(url, { method = 'GET', body, token } = {}) {
  const res = await fetch(url, { method, headers: { 'content-type': 'application/json', accept: 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  let data = null;
  try { data = await res.json(); } catch (_) { data = null; }
  return { status: res.status, data };
}
const members = (data) => (Array.isArray(data) ? data : (data && (data['hydra:member'] || data.member)) || []);

async function mailbox() {
  for (const base of MAIL_PROVIDERS) {
    try {
      const domains = await json(`${base}/domains`);
      const domain = members(domains.data).find((d) => d && d.domain && d.isActive !== false);
      if (!domain) continue;
      const address = `tikboz-qa-${rnd(10)}@${domain.domain}`;
      const password = `Qa-${rnd(16)}!`;
      const acc = await json(`${base}/accounts`, { method: 'POST', body: { address, password } });
      if (acc.status >= 300) continue;
      const tok = await json(`${base}/token`, { method: 'POST', body: { address, password } });
      if (tok.data && tok.data.token) return { base, address, token: tok.data.token };
    } catch (_) { /* next provider */ }
  }
  throw new Error('no throw-away inbox available');
}

async function waitForCode(box, subjectRe, seen, timeoutMs = 240000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const r = await json(`${box.base}/messages`, { token: box.token });
    for (const m of members(r.data)) {
      if (seen.has(m.id) || !subjectRe.test(m.subject || '')) continue;
      seen.add(m.id);
      const full = await json(`${box.base}/messages/${m.id}`, { token: box.token });
      const html = full.data && full.data.html;
      const text = `${(full.data && full.data.text) || ''}\n${Array.isArray(html) ? html.join('\n') : (html || '')}`;
      return (text.match(/\b(\d{6})\b/) || [])[1] || null;
    }
    await sleep(5000);
  }
  return null;
}

function summarizePrizes(list) {
  const byType = {};
  for (const p of list || []) byType[p.type || 'POINTS'] = (byType[p.type || 'POINTS'] || 0) + 1;
  return `${(list || []).length} active prize(s) ${JSON.stringify(byType)}`;
}

(async () => {
  for (let i = 0; i < 12; i += 1) {
    const h = await fetch(API.replace(/\/api$/, '/health')).catch(() => null);
    if (h && h.ok) break;
    await sleep(10000);
  }
  const box = await mailbox();
  const seen = new Set();
  const password = `Qa-${rnd(12)}A1!`;
  const deviceId = `qa-probe-${rnd(32)}`;
  const su = await json(`${API}/auth/register`, { method: 'POST', body: { email: box.address, password, name: 'TIKBOZ QA (automated read-only probe)', deviceId, clientFeatures: ['email-otp'] } });
  log(`signup: HTTP ${su.status}`);
  const code = await waitForCode(box, /Verification|تأكيد/i, seen);
  if (!code) throw new Error('verification e-mail not received');
  const v = await json(`${API}/auth/verify-email`, { method: 'POST', body: { email: box.address, code, deviceId } });
  const token = v.data && v.data.accessToken;
  log(`verify: HTTP ${v.status}`);
  if (!token) throw new Error('no session');

  const rw = await json(`${API}/referral-wheel`, { token });
  log('\n=== GET /api/referral-wheel (what the app receives) ===');
  log(`HTTP ${rw.status}`);
  if (rw.data) {
    const d = rw.data;
    log(`enabled: ${d.enabled}`);
    log(`schedule.state: ${d.schedule && d.schedule.state} | isOpen: ${d.schedule && d.schedule.isOpen} | label: ${d.schedule && d.schedule.label}`);
    log(`config.requiredInvites: ${d.config && d.config.requiredInvites} | title: ${d.config && d.config.title}`);
    log(`prizes: ${summarizePrizes(d.prizes)}`);
    log(`me.canSpin: ${d.me && d.me.canSpin} | availableInvites: ${d.me && d.me.availableInvites}`);
    log(`leaderboard.visible: ${d.leaderboard && d.leaderboard.visible}`);
    if (d.code || d.message) log(`code: ${d.code} | message: ${d.message}`);
  }
  const lw = await json(`${API}/wheel/prizes`, { token });
  log('\n=== GET /api/wheel/prizes (lucky wheel) ===');
  log(`HTTP ${lw.status}`);
  if (lw.data) {
    log(`prizes: ${summarizePrizes(lw.data.prizes)}`);
    const s = lw.data.status || {};
    log(`status.state: ${s.state} | playsRemaining: ${s.playsRemaining} | periodHours: ${s.periodHours}`);
  }
  const lb = await json(`${API}/referral-wheel/leaderboard`, { token });
  log(`\nGET /api/referral-wheel/leaderboard: HTTP ${lb.status}`);

  // clean-up
  const dr = await json(`${API}/user/delete-account/request`, { method: 'POST', token });
  const dc = dr.status === 200 ? await waitForCode(box, /deletion|حذف/i, seen) : null;
  if (dc) {
    const del = await json(`${API}/user/delete-account`, { method: 'POST', token, body: { code: dc, password } });
    log(`\nclean-up: QA account deleted HTTP ${del.status}`);
  } else log(`\nclean-up: deletion request HTTP ${dr.status} (code not received)`);
})().catch((e) => { console.log(`ERROR ${e.message}`); process.exitCode = 1; });
