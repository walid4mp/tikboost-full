/**
 * TIKBOZ v1.10 — published odds, on a REAL PostgreSQL through the REAL HTTP API.
 *   O1  /api/odds (no login): the standard and VIP tables are exactly weight / total of the pool each group draws from
 *   O2  /api/odds/me: the user's exact odds = the segments the server draws from (non-VIP and VIP user)
 *   O3  prizes for selected users are never listed publicly, only counted; the target user sees them in /me
 *   O4  /odds public page: 200, the percentages, HTML escaped, open without login
 *   O5  the daily chest table = the chest weights in the settings
 *   O6  a custom prize described as cash / gift card / crypto is refused (new and legacy admin endpoints); an in-app one is accepted
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const http = require('node:http');
const bcrypt = require('bcrypt');
const { PrismaClient } = require('@prisma/client');

const prisma = new PrismaClient();
let server; let baseUrl; let adminToken;
const APP = { 'X-TIKBOZ-Features': 'email-otp,wheel-v2', 'X-TIKBOZ-Channel': 'play' };
const DAY = 86400000;

async function api(p, { method = 'GET', body, token, headers = {} } = {}) {
  const res = await fetch(`${baseUrl}${p}`, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch (_) { json = null; }
  return { status: res.status, body: json, text, type: res.headers.get('content-type') || '' };
}
const uid = () => crypto.randomBytes(4).toString('hex');
async function makeUser(over = {}) {
  const id = uid();
  return prisma.user.create({ data: { email: `v110-${id}@example.com`, name: `V110 ${id}`, password: await bcrypt.hash('Passw0rd!x', 4), referralCode: `V110${id}`.toUpperCase(), emailVerified: true, deviceId: `v110-device-${id}`.padEnd(40, 'x'), ...over } });
}
async function login(u) {
  const r = await api('/api/auth/login', { method: 'POST', body: { email: u.email, password: 'Passw0rd!x', deviceId: u.deviceId }, headers: APP });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.accessToken;
}
/** Admin: these prizes become the only active ones of the wheel, with the given odds (validated table, total 100 %). */
async function setWheel(wheel, specs) {
  const ids = [];
  for (const s of specs) {
    // eslint-disable-next-line no-await-in-loop
    const c = await api(`/api/admin/wheels/${wheel}/prizes`, { method: 'POST', token: adminToken, body: { color: '#7C3AED', type: 'POINTS', ...s.body } });
    assert.equal(c.status, 201, JSON.stringify(c.body));
    ids.push(c.body.item.id);
  }
  const list = await api(`/api/admin/wheels/${wheel}/prizes`, { token: adminToken });
  for (const p of list.body.items.filter((x) => x.isActive && !ids.includes(x.id))) {
    // eslint-disable-next-line no-await-in-loop
    const off = await api(`/api/admin/wheels/${wheel}/prizes/${p.id}/toggle`, { method: 'POST', token: adminToken, body: { isActive: false } });
    assert.equal(off.status, 200, JSON.stringify(off.body));
  }
  const o = await api(`/api/admin/wheels/${wheel}/odds`, { method: 'PUT', token: adminToken, body: { items: ids.map((id, i) => ({ id, chancePct: specs[i].pct })) } });
  assert.equal(o.status, 200, JSON.stringify(o.body));
  return ids;
}
const byId = (rows) => Object.fromEntries(rows.map((r) => [r.id, r.chancePct]));

test.before(async () => {
  server = http.createServer(require('../src/app'));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  const r = await api('/api/admin-panel/login', { method: 'POST', body: { email: process.env.SEED_ADMIN_EMAIL || 'admin@tikboz.test', password: process.env.SEED_ADMIN_PASSWORD || 'StrongTempAdminPassword_123' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  adminToken = r.body.accessToken;
});
test.after(async () => {
  await prisma.$disconnect();
  if (server) await new Promise((r) => server.close(() => r()));
});

test('O1-O2. public tables per group and the exact personal odds match the pool the server draws from', async () => {
  const [a, b, v, n] = await setWheel('main', [
    { pct: 50, body: { label: 'O1 50 نقطة', points: 50 } },
    { pct: 25, body: { label: 'O1 100 نقطة', points: 100 } },
    { pct: 15, body: { label: 'O1 VIP فقط', points: 300, audience: 'VIP' } },
    { pct: 10, body: { label: 'O1 لغير VIP', points: 20, audience: 'NON_VIP' } },
  ]);
  const pub = await api('/api/odds');
  assert.equal(pub.status, 200, JSON.stringify(pub.body));
  const L = pub.body.wheels.LUCKY;
  // standard users draw from a, b, n (85 % of the weight) ; VIP from a, b, v (90 %)
  assert.deepEqual(byId(L.standard), { [a]: 58.82, [b]: 29.41, [n]: 11.76 });
  assert.deepEqual(byId(L.vip), { [a]: 55.56, [b]: 27.78, [v]: 16.67 });
  assert.equal(L.vipDiffers, true);
  assert.equal(pub.body.vipGivesSpins, false); assert.equal(pub.body.spinsPurchasable, false); assert.equal(pub.body.cashPrizes, false);
  assert.ok(pub.body.method.ar.length >= 5 && pub.body.method.en.length === pub.body.method.ar.length);

  const plain = await makeUser();
  const vipUser = await makeUser({ vipProUntil: new Date(Date.now() + 10 * DAY), vipPlanKey: 'vip_monthly' });
  for (const [u, expected] of [[plain, L.standard], [vipUser, L.vip]]) {
    // eslint-disable-next-line no-await-in-loop
    const t = await login(u);
    // eslint-disable-next-line no-await-in-loop
    const me = await api('/api/odds/me', { token: t, headers: APP });
    assert.equal(me.status, 200, JSON.stringify(me.body));
    assert.equal(me.body.mine.LUCKY.isVip, u === vipUser);
    assert.deepEqual(byId(me.body.mine.LUCKY.rows), byId(expected));
    // the segments the app receives are exactly the prizes with a published chance
    // eslint-disable-next-line no-await-in-loop
    const seg = await api('/api/wheel/prizes', { token: t, headers: APP });
    assert.deepEqual(seg.body.prizes.map((p) => p.id).sort(), me.body.mine.LUCKY.rows.map((r) => r.id).sort());
  }
  assert.equal((await api('/api/odds/me')).status, 401, 'personal odds need a login');
});

test('O3. a prize for selected users is only counted publicly; the target user sees it with its real chance', async () => {
  const target = await makeUser();
  const [a, s] = await setWheel('main', [
    { pct: 80, body: { label: 'O3 عامة', points: 10 } },
    { pct: 20, body: { label: 'O3 مخصصة', points: 99, audience: 'SELECTED', targetUsers: [target.email] } },
  ]);
  const pub = await api('/api/odds');
  assert.deepEqual(byId(pub.body.wheels.LUCKY.standard), { [a]: 100 });
  assert.equal(pub.body.wheels.LUCKY.targetedPrizes, 1);
  const me = await api('/api/odds/me', { token: await login(target), headers: APP });
  assert.deepEqual(byId(me.body.mine.LUCKY.rows), { [a]: 80, [s]: 20 });
});

test('O4. the public /odds page shows the percentages, escapes labels and needs no login', async () => {
  await setWheel('main', [{ pct: 100, body: { label: 'O4 <b>x</b> نقاط', points: 5 } }]);
  const r = await api('/odds');
  assert.equal(r.status, 200);
  assert.match(r.type, /text\/html/);
  assert.match(r.text, /100\.00%/);
  assert.ok(r.text.includes('O4 &lt;b&gt;x&lt;/b&gt; نقاط') && !r.text.includes('<b>x</b>'), 'labels are escaped');
  assert.match(r.text, /Spins cannot be bought/);
});

test('O5. the daily chest table is computed from the chest weights in the settings', async () => {
  const pub = await api('/api/odds');
  const { getSettings } = require('../src/services/appSettings.service');
  const chest = (await getSettings()).chest;
  const items = chest.rewards.filter((r) => r.enabled !== false);
  const total = items.reduce((t, r) => t + r.weight, 0);
  assert.equal(pub.body.chest.rows.length, items.length);
  const sum = pub.body.chest.rows.reduce((t, r) => t + r.chancePct, 0);
  assert.ok(Math.abs(sum - 100) < 0.05, `sum ${sum}`);
  for (const r of items) {
    const want = Math.round((r.weight / total) * 10000) / 100;
    const label = r.type === 'extra_spin' ? `${r.extraSpins || 1} محاولة دوران إضافية` : `${r.points} نقطة`;
    assert.ok(pub.body.chest.rows.some((x) => x.label === label && x.chancePct === want), `${label} ${want}`);
  }
});

test('O6. custom prizes must be in-app benefits: cash, gift cards and crypto are refused on every admin endpoint', async () => {
  for (const body of [
    { label: 'جائزة 10$', type: 'CUSTOM', giftText: '10$ PayPal' },
    { label: 'هدية', type: 'CUSTOM', giftText: 'بطاقة هدايا جوجل بلاي' },
    { label: 'USDT 5', type: 'CUSTOM', giftText: 'تحويل إلى محفظتك' },
  ]) {
    // eslint-disable-next-line no-await-in-loop
    const r = await api('/api/admin/wheels/main/prizes', { method: 'POST', token: adminToken, body: { color: '#7C3AED', ...body } });
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.equal(r.body.code, 'PRIZE_CASH_NOT_ALLOWED');
  }
  const ok = await api('/api/admin/wheels/main/prizes', { method: 'POST', token: adminToken, body: { color: '#7C3AED', label: 'إطار ذهبي', type: 'CUSTOM', giftText: 'إطار ذهبي لصورتك داخل التطبيق لمدة 30 يوماً' } });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  const legacy = await api('/api/admin/wheels/referral/prizes', { method: 'POST', token: adminToken, body: { label: 'هدية', type: 'GIFT', giftText: 'كاش 20 دولار', weight: 0 } });
  assert.equal(legacy.status, 400, JSON.stringify(legacy.body));
  const legacyMain = await api('/api/admin/wheel/prizes', { method: 'POST', token: adminToken, body: { label: 'هدية', type: 'GIFT', giftText: 'Amazon gift card', weight: 0 } });
  assert.equal(legacyMain.status, 400, JSON.stringify(legacyMain.body));
});
