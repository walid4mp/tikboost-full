/**
 * TIKBOZ v1.7 — the mandatory wheel tests on a REAL PostgreSQL through the REAL HTTP API (CI: postgres:16 service,
 * after `prisma migrate reset` + seed). The admin configures everything through the admin API (prizes, odds,
 * participation rules); to know the outcome of a draw the admin sets one prize to 100 % — the same validated odds
 * table the panel uses, the random generator itself is never touched.
 *   W1-W5  both wheels load from the server, lucky spin pays points
 *   W6-W7  VIP 7 days win = real subscription + VIP perk + notification
 *   W8     VIP subscriber: days added to the current end
 *   W9     VIP discount coupon: shown, used once on a VIP request, used after approval
 *   W10    no double delivery: retried request id, parallel taps
 *   W11    no spin without a play / participation, admin participation
 *   W12-13 referral wheel: required referrals, levels, participations update
 *   W14    the reward is in "My rewards";  W15 the winner is in the admin winners list
 *   W16    results survive a real restart of the backend process (child process, same database)
 *   + database guarantees (append-only spins, participation and stock constraints), old app -> 426, Play build.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const http = require('node:http');
const path = require('node:path');
const { spawn } = require('node:child_process');
const bcrypt = require('bcrypt');
const { PrismaClient } = require('@prisma/client');

const prisma = new PrismaClient();
let server;
let baseUrl;
let adminToken;
const DAY = 86400000;
const APP = { 'X-TIKBOZ-Features': 'email-otp,wheel-v2', 'X-TIKBOZ-Channel': 'play' };

async function api(p, { method = 'GET', body, token, headers = {}, base = baseUrl } = {}) {
  const res = await fetch(`${base}${p}`, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let json = null;
  try { json = await res.json(); } catch (_) { json = null; }
  return { status: res.status, body: json };
}
const uid = () => crypto.randomBytes(4).toString('hex');
const key = () => `it-${uid()}${uid()}`;
async function makeUser(over = {}) {
  const id = uid();
  return prisma.user.create({ data: { email: `v17-${id}@example.com`, name: `V17 ${id}`, password: await bcrypt.hash('Passw0rd!x', 4), referralCode: `V17${id}`.toUpperCase(), emailVerified: true, deviceId: `v17-device-${id}`.padEnd(40, 'x'), ...over } });
}
async function login(u, base = baseUrl) {
  const r = await api('/api/auth/login', { method: 'POST', body: { email: u.email, password: 'Passw0rd!x', deviceId: u.deviceId }, headers: APP, base });
  assert.equal(r.status, 200, `login: ${JSON.stringify(r.body)}`);
  return r.body.accessToken;
}
async function spinLucky(token, requestId = key(), headers = APP) {
  return api('/api/wheel/spin', { method: 'POST', token, body: { requestId }, headers });
}
const userRow = (id) => prisma.user.findUnique({ where: { id } });

/** Admin: this prize becomes the only active one of the wheel, with 100 % (validated odds table). */
async function onlyPrize(wheel, body) {
  const created = await api(`/api/admin/wheels/${wheel}/prizes`, { method: 'POST', token: adminToken, body: { color: '#7C3AED', ...body } });
  assert.equal(created.status, 201, `create prize: ${JSON.stringify(created.body)}`);
  const list = await api(`/api/admin/wheels/${wheel}/prizes`, { token: adminToken });
  for (const p of list.body.items.filter((x) => x.isActive && x.id !== created.body.item.id)) {
    // eslint-disable-next-line no-await-in-loop
    const off = await api(`/api/admin/wheels/${wheel}/prizes/${p.id}/toggle`, { method: 'POST', token: adminToken, body: { isActive: false } });
    assert.equal(off.status, 200, JSON.stringify(off.body));
  }
  const odds = await api(`/api/admin/wheels/${wheel}/odds`, { method: 'PUT', token: adminToken, body: { items: [{ id: created.body.item.id, chancePct: 100 }] } });
  assert.equal(odds.status, 200, `odds: ${JSON.stringify(odds.body)}`);
  return created.body.item;
}
async function luckyConfig(over = {}) {
  const r = await api('/api/admin/wheels/main/config', { method: 'PUT', token: adminToken, body: { enabled: true, dailySpinsLimit: 1, periodHours: 24, startsAt: null, endsAt: null, maxTotalSpinsPerUser: 0, ...over } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
}
async function qualified(owner, n) {
  for (let i = 0; i < n; i += 1) {
    const f = await makeUser({ referredById: owner.id }); // eslint-disable-line no-await-in-loop
    await prisma.referralInvite.create({ data: { referrerId: owner.id, refereeId: f.id, status: 'QUALIFIED', qualifiedAt: new Date() } }); // eslint-disable-line no-await-in-loop
  }
}

test.before(async () => {
  const app = require('../src/app');
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  const r = await api('/api/admin-panel/login', { method: 'POST', body: { email: process.env.SEED_ADMIN_EMAIL || 'admin@tikboz.test', password: process.env.SEED_ADMIN_PASSWORD || 'StrongTempAdminPassword_123' } });
  assert.equal(r.status, 200, `admin login: ${JSON.stringify(r.body)}`);
  adminToken = r.body.accessToken;
});

test.after(async () => {
  await prisma.$disconnect();
  if (server) await new Promise((resolve) => server.close(() => resolve()));
});

test('W1-W5. the lucky wheel loads its prizes from the server and a spin pays the points the server chose', async () => {
  await luckyConfig();
  const prize = await onlyPrize('main', { label: '25 نقطة', type: 'POINTS', points: 25 });
  const u = await makeUser();
  const token = await login(u);
  const list = await api('/api/wheel/prizes', { token, headers: APP });
  assert.equal(list.status, 200);
  assert.deepEqual(list.body.prizes.map((p) => p.id), [prize.id], 'the app receives exactly the server segments');
  assert.equal(list.body.status.spinsAvailable, 1);
  const s = await spinLucky(token);
  assert.equal(s.status, 200, JSON.stringify(s.body));
  assert.equal(s.body.prize.id, prize.id); assert.equal(s.body.points, '25'); assert.equal(s.body.reward.status, 'DELIVERED');
  assert.equal((await userRow(u.id)).points, 25n);
  const spin = await prisma.spinLog.findFirst({ where: { userId: u.id } });
  assert.equal(spin.rewardId, s.body.reward.id, 'the result was stored before the app got it');
});

test('W10. no double delivery: the same request id replays, 6 parallel taps with one play give one spin', async () => {
  await luckyConfig({ dailySpinsLimit: 1 });
  await onlyPrize('main', { label: '9 نقاط', type: 'POINTS', points: 9 });
  const u = await makeUser();
  const token = await login(u);
  const id = key();
  const a = await spinLucky(token, id);
  const b = await spinLucky(token, id);
  assert.equal(a.status, 200); assert.equal(b.status, 200); assert.equal(b.body.replayed, true);
  assert.equal((await userRow(u.id)).points, 9n);
  const v = await makeUser();
  const vt = await login(v);
  const burst = await Promise.all(Array.from({ length: 6 }, () => spinLucky(vt)));
  assert.equal(burst.filter((r) => r.status === 200).length, 1, JSON.stringify(burst.map((r) => r.status)));
  assert.equal(await prisma.spinLog.count({ where: { userId: v.id } }), 1);
  assert.equal(await prisma.wheelReward.count({ where: { userId: v.id } }), 1);
  assert.equal((await userRow(v.id)).points, 9n);
});

test('W11. no spin without a play or a participation; the admin gives one participation (logged with the reason)', async () => {
  await luckyConfig({ dailySpinsLimit: 1 });
  await onlyPrize('main', { label: '3 نقاط', type: 'POINTS', points: 3 });
  const u = await makeUser();
  const token = await login(u);
  assert.equal((await spinLucky(token)).status, 200);
  const no = await spinLucky(token);
  assert.equal(no.status, 429); assert.equal(no.body.code, 'DAILY_SPIN_LIMIT');
  const g = await api(`/api/admin/wheels/users/${u.id}/grant`, { method: 'POST', token: adminToken, body: { kind: 'SPINS', wheel: 'LUCKY', quantity: 1, reason: 'تعويض CI', idempotencyKey: key() } });
  assert.equal(g.status, 201, JSON.stringify(g.body));
  const yes = await spinLucky(token);
  assert.equal(yes.status, 200); assert.equal(yes.body.source, 'CREDIT');
  assert.equal((await spinLucky(token)).status, 429);
  const log = await prisma.adminLog.findFirst({ where: { action: 'WHEEL_GRANT_SPINS', target: u.id } });
  assert.equal(log.details.reason, 'تعويض CI');
});

test('W6, W7, W14. VIP 7 days: real subscription, VIP perk works, badge state, notification, in "My rewards"', async () => {
  const { updateSettings } = require('../src/services/appSettings.service');
  await updateSettings({ vipPro: { rewards: { dailyPoints: 15 } } });
  await luckyConfig();
  await onlyPrize('main', { label: 'VIP 7 أيام', type: 'VIP_DAYS', vipDays: 7, isOffer: true });
  const u = await makeUser();
  const token = await login(u);
  const before = await api('/api/vip/rewards/claim', { method: 'POST', token, body: { kind: 'DAILY' }, headers: APP });
  assert.equal(before.status, 403, 'VIP perk refused before the win');
  const t0 = Date.now();
  const s = await spinLucky(token);
  assert.equal(s.status, 200, JSON.stringify(s.body));
  assert.equal(s.body.reward.type, 'VIP_DAYS'); assert.equal(s.body.reward.status, 'DELIVERED'); assert.equal(s.body.vip.active, true);
  const row = await userRow(u.id);
  assert.ok(Math.abs(new Date(row.vipProUntil).getTime() - (t0 + 7 * DAY)) < 120000, 'ends in 7 days');
  const sub = await prisma.vipSubscription.findFirst({ where: { userId: u.id, kind: 'WHEEL' } });
  assert.equal(sub.status, 'ACTIVE');
  const st = await api('/api/vip/status', { token, headers: APP });
  assert.equal(st.body.vip.active, true);
  const perk = await api('/api/vip/rewards/claim', { method: 'POST', token, body: { kind: 'DAILY' }, headers: APP });
  assert.equal(perk.status, 200, `VIP perk after the win: ${JSON.stringify(perk.body)}`);
  const notes = await api('/api/notifications', { token, headers: APP });
  assert.ok(JSON.stringify(notes.body).includes('VIP'), 'winner notified');
  const mine = await api('/api/my-rewards', { token, headers: APP });
  assert.equal(mine.status, 200);
  assert.equal(mine.body.items[0].type, 'VIP_DAYS'); assert.equal(mine.body.summary.vipDaysWon, 7);
  assert.equal(mine.body.history[0].wheel, 'LUCKY');
});

test('W8. a VIP subscriber who wins 7 days keeps the current end + 7 days', async () => {
  await luckyConfig();
  await onlyPrize('main', { label: 'VIP 7', type: 'VIP_DAYS', vipDays: 7, existingVipPolicy: 'ADD_TO_END' });
  const u = await makeUser();
  const g = await api('/api/admin/vip/grant', { method: 'POST', token: adminToken, body: { userId: u.id, durationDays: 20 } });
  assert.equal(g.status, 201, JSON.stringify(g.body));
  const end0 = new Date((await userRow(u.id)).vipProUntil).getTime();
  const token = await login(u);
  const s = await spinLucky(token);
  assert.equal(s.body.reward.policyApplied, 'ADD_TO_END');
  assert.equal(new Date((await userRow(u.id)).vipProUntil).getTime(), end0 + 7 * DAY);
});

test('W9. VIP discount offer: coupon shown, used exactly once by a Google Play subscription verified on the server (fake Play API)', async () => {
  await luckyConfig();
  await onlyPrize('main', { label: 'خصم 50% على VIP', type: 'VIP_DISCOUNT', discountPct: 50, rewardValidDays: 10, isOffer: true });
  const u = await makeUser();
  const token = await login(u);
  const s = await spinLucky(token);
  assert.equal(s.body.reward.type, 'VIP_DISCOUNT'); assert.equal(s.body.reward.status, 'ACTIVE');
  const settingsSvc = require('../src/services/appSettings.service');
  const cur = await settingsSvc.getSettings();
  const planKey = (await api('/api/vip/status', { token, headers: APP })).body.discounts[0].plans[0].key;
  await settingsSvc.updateSettings({ vipPro: { plans: cur.vipPro.plans.map((p) => (p.key === planKey ? { ...p, discountProducts: { ...(p.discountProducts || {}), 50: `${planKey}_50off` } } : p)) } });
  const d = (await api('/api/vip/status', { token, headers: APP })).body.discounts[0];
  assert.equal(d.discountPct, 50);
  assert.equal(d.plans[0].playProductId, `${planKey}_50off`);
  const old = await api('/api/vip/subscribe', { method: 'POST', token, headers: { ...APP, 'X-TIKBOZ-Channel': 'direct' }, body: { planKey, method: 'baridimob', transactionId: `TX-${uid()}`, discountRewardId: d.id } });
  assert.equal(old.status, 410, 'manual VIP requests were removed');
  const gp = require('../src/services/googlePlay.service');
  const play = require('./helpers/fakeGooglePlay').fakeGooglePlay(); // TEST DOUBLE of the Google Play Developer API
  gp.setApiClient(play.api);
  try {
    const t1 = play.subscribe(`${planKey}_50off`, u.id);
    const ok = await api('/api/billing/google-play/verify', { method: 'POST', token, headers: APP, body: { type: 'subs', planKey, productId: `${planKey}_50off`, purchaseToken: t1, discountRewardId: d.id } });
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
    assert.equal((await prisma.wheelReward.findUnique({ where: { id: d.id } })).status, 'USED');
    const t2 = play.subscribe(`${planKey}_50off`, u.id);
    const again = await api('/api/billing/google-play/verify', { method: 'POST', token, headers: APP, body: { type: 'subs', planKey, productId: `${planKey}_50off`, purchaseToken: t2, discountRewardId: d.id } });
    assert.equal(again.status, 409, 'a coupon is used once'); assert.equal(again.body.code, 'DISCOUNT_NOT_ACTIVE');
  } finally { gp.setApiClient(null); await settingsSvc.updateSettings({ vipPro: { plans: cur.vipPro.plans } }); }
});

test('W12, W13. referral wheel: refused below the required referrals, one participation at 3, counters update', async () => {
  await onlyPrize('referral', { label: '10 نقاط إحالة', type: 'POINTS', points: 10 });
  const cfg = await api('/api/admin/wheels/referral/config', { method: 'PUT', token: adminToken, body: { enabled: true, schedule: { type: 'ALWAYS' }, participation: { levels: [{ referrals: 3, spins: 1 }], repeat: true } } });
  assert.equal(cfg.status, 200, JSON.stringify(cfg.body));
  const owner = await makeUser();
  await qualified(owner, 2);
  const token = await login(owner);
  let st = await api('/api/referral-wheel', { token, headers: APP });
  assert.equal(st.status, 200);
  assert.equal(st.body.enabled, true); assert.equal(st.body.prizes.length, 1, 'the referral wheel shows its prizes');
  assert.equal(st.body.me.spinsAvailable, 0); assert.equal(st.body.me.referrals.nextLevel.missing, 1);
  const no = await api('/api/referral-wheel/spin', { method: 'POST', token, headers: APP, body: { requestId: key() } });
  assert.equal(no.status, 403); assert.equal(no.body.code, 'NOT_ENOUGH_INVITES');
  await qualified(owner, 1);
  st = await api('/api/referral-wheel', { token, headers: APP });
  assert.equal(st.body.me.spinsAvailable, 1); assert.equal(st.body.me.canSpin, true);
  const s = await api('/api/referral-wheel/spin', { method: 'POST', token, headers: APP, body: { requestId: key() } });
  assert.equal(s.status, 200, JSON.stringify(s.body)); assert.equal(s.body.points, '10'); assert.equal(s.body.me.spinsAvailable, 0);
  assert.equal(await prisma.referralInvite.count({ where: { referrerId: owner.id } }), 3, 'referral history kept');
  // levels 10 => 3 and 20 => 5 (new rules = new epoch; the 3 referrals already converted are not counted twice)
  const lv = await api('/api/admin/wheels/referral/config', { method: 'PUT', token: adminToken, body: { participation: { levels: [{ referrals: 10, spins: 3 }, { referrals: 20, spins: 5 }], repeat: false } } });
  assert.equal(lv.status, 200);
  await qualified(owner, 12); // 15 qualified, 3 already used -> 12 available -> level 10 reached (+3), 2 toward level 20
  st = await api('/api/referral-wheel', { token, headers: APP });
  assert.equal(st.body.me.spinsAvailable, 3);
  assert.equal(st.body.me.referrals.nextLevel.missing, 8);
  await qualified(owner, 10); // level 20 reached (+5); no repeat -> rules exhausted
  st = await api('/api/referral-wheel', { token, headers: APP });
  assert.equal(st.body.me.spinsAvailable, 8);
  assert.equal(st.body.me.referrals.exhausted, true);
});

test('W15. the winner and the participant appear in the admin panel API (search by e-mail)', async () => {
  await luckyConfig();
  await onlyPrize('main', { label: '4 نقاط', type: 'POINTS', points: 4 });
  const u = await makeUser();
  const token = await login(u);
  const s = await spinLucky(token);
  const w = await api(`/api/admin/wheels/winners?q=${encodeURIComponent(u.email)}`, { token: adminToken });
  assert.equal(w.status, 200);
  assert.equal(w.body.items[0].operationId, s.body.reward.id); assert.equal(w.body.items[0].userEmail, u.email);
  const p = await api(`/api/admin/wheels/participants?wheel=LUCKY&q=${encodeURIComponent(u.email)}`, { token: adminToken });
  assert.equal(p.body.items[0].userId, u.id); assert.equal(p.body.items[0].spins, 1);
});

test('database guarantees: spin rows are append-only, a participation cannot be over-used, stock cannot go below zero', async () => {
  const spin = await prisma.spinLog.findFirst();
  await assert.rejects(() => prisma.$executeRaw`UPDATE "SpinLog" SET "points" = 999 WHERE "id" = ${spin.id}`, /append-only/);
  await assert.rejects(() => prisma.$executeRaw`DELETE FROM "SpinLog" WHERE "id" = ${spin.id}`, /append-only/);
  const u = await makeUser();
  const c = await prisma.wheelSpinCredit.create({ data: { userId: u.id, wheel: 'LUCKY', quantity: 1, source: 'ADMIN_GRANT' } });
  await prisma.wheelSpinCredit.update({ where: { id: c.id }, data: { usedCount: 1 } });
  await assert.rejects(() => prisma.wheelSpinCredit.update({ where: { id: c.id }, data: { usedCount: 2 } }), /usage_check|check constraint/i);
  const p = await prisma.wheelPrize.create({ data: { label: 'stock', points: 1n, weight: 0, color: '#123456', stockTotal: 1, stockUsed: 1, isActive: false } });
  await assert.rejects(() => prisma.wheelPrize.update({ where: { id: p.id }, data: { stockUsed: 2 } }), /limits_check|check constraint/i);
});

test('an app older than 1.7 is asked to update before spinning VIP prizes; manual purchases are gone (410)', async () => {
  await luckyConfig();
  await onlyPrize('main', { label: 'VIP 1', type: 'VIP_DAYS', vipDays: 1 });
  const u = await makeUser();
  const token = await login(u);
  const old = await spinLucky(token, key(), {});
  assert.equal(old.status, 426); assert.equal(old.body.code, 'APP_UPDATE_REQUIRED');
  assert.equal(await prisma.spinLog.count({ where: { userId: u.id } }), 0);
  const pkg = await prisma.pointPackage.findFirst({ where: { isActive: true } });
  if (pkg) {
    const buy = await api('/api/packages/buy', { method: 'POST', token, headers: APP, body: { packageId: pkg.id, method: 'baridimob', transactionId: `T-${uid()}` } });
    assert.equal(buy.status, 410); assert.equal(buy.body.code, 'PAYMENT_METHOD_REMOVED');
  }
});

test('W16. results survive a real restart of the backend process (same database, new process)', async () => {
  await luckyConfig();
  await onlyPrize('main', { label: '6 نقاط', type: 'POINTS', points: 6 });
  const u = await makeUser();
  const port = 4300 + Math.floor(Math.random() * 500);
  const start = () => {
    const child = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], { env: { ...process.env, PORT: String(port), NODE_ENV: 'test' }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { out += d; });
    child.output = () => out;
    return child;
  };
  const waitUp = async (child) => {
    for (let i = 0; i < 120; i += 1) {
      try { const r = await fetch(`http://127.0.0.1:${port}/health`); if (r.ok) return; } catch (_) { /* not yet */ } // eslint-disable-line no-await-in-loop
      await new Promise((r) => setTimeout(r, 500)); // eslint-disable-line no-await-in-loop
    }
    throw new Error(`server did not start: ${child.output().slice(-2000)}`);
  };
  const stop = (child) => new Promise((resolve) => { child.once('exit', resolve); child.kill('SIGTERM'); setTimeout(() => child.kill('SIGKILL'), 8000); });
  const base = `http://127.0.0.1:${port}`;
  let child = start();
  await waitUp(child);
  const token = await login(u, base);
  const s = await api('/api/wheel/spin', { method: 'POST', token, body: { requestId: key() }, headers: APP, base });
  assert.equal(s.status, 200, JSON.stringify(s.body));
  await stop(child);
  child = start();
  await waitUp(child);
  try {
    const token2 = await login(u, base);
    const mine = await api('/api/my-rewards', { token: token2, headers: APP, base });
    assert.ok(mine.body.items.some((r) => r.operationId === s.body.reward.id), 'the reward is still there after the restart');
    const w = await api(`/api/admin/wheels/winners?q=${encodeURIComponent(u.email)}`, { token: adminToken, base });
    assert.equal(w.body.items[0].operationId, s.body.reward.id);
    assert.equal((await userRow(u.id)).points, 6n);
  } finally {
    await stop(child);
  }
});
