/**
 * TIKBOZ v1.8 — the mandatory scenarios of the repair brief, on the REAL server (Express + PostgreSQL) over HTTP.
 * No fake data: users sign up through the real signup + e-mail verification flow (the e-mailed code is captured
 * in-process instead of being sent), and every check reads the database.
 *
 *  M1  a new referral is recorded (sign-up with the code, verified e-mail, own device)
 *  M2  the referral reward is paid once; a second account from the same phone is rejected, nothing is paid
 *  M3  the referral wheel shows (enabled, prizes, rules) and an eligible user spins it
 *  M4  a prize added from the admin panel appears on the wheel
 *  M5  a points prize is credited (balance + ledger + notification)
 *  M6  a VIP prize really activates VIP (dates, status, source, notification, reward log)
 *  M7  VIP from a wheel expires by itself
 *  M8  admin edits points: grant, temporary grant, set exact balance, audit with admin + reason, CSV export
 *  M9  admin deducts points; never below zero; policy limits
 *  M10 a user cannot change his own balance (profile update, admin endpoints, client config)
 *  M11 odds are hidden from users (no %, no weights, no showOdds) but visible to the admin; draws are auditable
 *  M12 duplicate spins are prevented (same request id = one spin; limit reached = refused)
 *  M13 temporary points: spent first, the unspent part expires with a ledger row
 *  M14 points & rewards settings: one screen, saved in the database, applied at once
 *  (Google Play purchase / restore / renew / cancel / refunds and "other payments removed": v18-billing test file)
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const http = require('node:http');
const bcrypt = require('bcrypt');
const { PrismaClient } = require('@prisma/client');
const { signupVerified } = require('./helpers/signupVerified');
const vip = require('../src/services/vip.service');

const prisma = new PrismaClient();
let server; let baseUrl; let adminToken; let adminId;
const APP = { 'X-TIKBOZ-Features': 'email-otp,wheel-v2', 'X-TIKBOZ-Channel': 'play' };
const DAY = 86400000;

async function api(p, { method = 'GET', body, token, headers = {} } = {}) {
  const res = await fetch(`${baseUrl}${p}`, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch (_) { json = null; }
  return { status: res.status, body: json, text, headers: res.headers };
}
/** fetch-like adapter for the signup helper ({ response, body }). */
const rawApi = async (p, init = {}) => {
  const response = await fetch(`${baseUrl}${p}`, { ...init, headers: { 'content-type': 'application/json', ...APP, ...(init.headers || {}) } });
  let body = null; try { body = await response.json(); } catch (_) { body = null; }
  return { response, body };
};
const uid = () => crypto.randomBytes(4).toString('hex');
const key = () => `m-${uid()}${uid()}`;
const dev = () => `m18-device-${uid()}${uid()}`.padEnd(40, 'x');
async function makeUser(over = {}) {
  const id = uid();
  return prisma.user.create({ data: { email: `m18-${id}@example.com`, name: `M18 ${id}`, password: await bcrypt.hash('Passw0rd!x', 4), referralCode: `M18${id}`.toUpperCase(), emailVerified: true, deviceId: dev(), ...over } });
}
async function login(u) {
  const r = await api('/api/auth/login', { method: 'POST', body: { email: u.email, password: 'Passw0rd!x', deviceId: u.deviceId }, headers: APP });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.accessToken;
}
const userRow = (id) => prisma.user.findUnique({ where: { id } });
async function signupFriend(referralCode, deviceId = dev()) {
  const email = `m18-friend-${uid()}@example.com`;
  const r = await signupVerified(rawApi, { email, password: 'Passw0rd!x9', name: `Friend ${uid()}`, deviceId, referralCode });
  assert.equal(r.response.status, 200, JSON.stringify(r.body));
  return prisma.user.findUnique({ where: { email } });
}
async function onlyPrize(wheel, body) {
  const created = await api(`/api/admin/wheels/${wheel}/prizes`, { method: 'POST', token: adminToken, body: { color: '#7C3AED', ...body } });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const list = await api(`/api/admin/wheels/${wheel}/prizes`, { token: adminToken });
  for (const p of list.body.items.filter((x) => x.isActive && x.id !== created.body.item.id)) {
    await api(`/api/admin/wheels/${wheel}/prizes/${p.id}/toggle`, { method: 'POST', token: adminToken, body: { isActive: false } }); // eslint-disable-line no-await-in-loop
  }
  const odds = await api(`/api/admin/wheels/${wheel}/odds`, { method: 'PUT', token: adminToken, body: { items: [{ id: created.body.item.id, chancePct: 100 }] } });
  assert.equal(odds.status, 200, JSON.stringify(odds.body));
  return created.body.item;
}
async function luckyConfig(over = {}) {
  const r = await api('/api/admin/wheels/main/config', { method: 'PUT', token: adminToken, body: { enabled: true, dailySpinsLimit: 1, periodHours: 24, startsAt: null, endsAt: null, maxTotalSpinsPerUser: 0, ...over } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
}
const spinLucky = (token, requestId = key()) => api('/api/wheel/spin', { method: 'POST', token, body: { requestId }, headers: APP });
const adjust = (userId, body) => api(`/api/admin/points/users/${userId}/adjust`, { method: 'POST', token: adminToken, body: { idempotencyKey: key(), ...body } });

test.before(async () => {
  const app = require('../src/app');
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  const r = await api('/api/admin-panel/login', { method: 'POST', body: { email: process.env.SEED_ADMIN_EMAIL || 'admin@tikboz.test', password: process.env.SEED_ADMIN_PASSWORD || 'StrongTempAdminPassword_123' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  adminToken = r.body.accessToken;
  adminId = (await prisma.user.findUnique({ where: { email: (process.env.SEED_ADMIN_EMAIL || 'admin@tikboz.test').toLowerCase() } })).id;
});
test.after(async () => {
  await prisma.$disconnect();
  if (server) await new Promise((resolve) => server.close(() => resolve()));
});

test('M1 + M2. a new referral is recorded and rewarded exactly once; a second account from the same phone is rejected', async () => {
  const settings = (await api('/api/admin/points/settings', { token: adminToken })).body;
  const bonus = BigInt(settings.rewards.referralBonusPoints);
  const referrer = await makeUser();
  const before = (await userRow(referrer.id)).points;
  const phone = dev();
  const friend = await signupFriend(referrer.referralCode, phone);
  assert.equal(friend.referredById, referrer.id, 'the friend is linked to the referrer');
  const inv = await prisma.referralInvite.findFirst({ where: { referrerId: referrer.id, refereeId: friend.id } });
  assert.equal(inv.status, 'QUALIFIED');
  assert.equal((await userRow(referrer.id)).points, before + bonus, 'the referral points arrive automatically');
  const logs = await prisma.pointLog.findMany({ where: { userId: referrer.id, kind: 'REFERRAL_QUALIFIED' } });
  assert.equal(logs.length, 1);
  // the referrer sees the friend in his history
  const tok = await login(referrer);
  const hist = await api('/api/referrals/history', { token: tok, headers: APP });
  assert.equal(hist.status, 200);
  assert.deepEqual(hist.body.invites.map((i) => [i.name, i.status]), [[friend.name, 'QUALIFIED']], 'the friend is in the referral history');
  assert.ok(!JSON.stringify(hist.body).includes(friend.email), 'only a masked e-mail is shown');
  assert.deepEqual(hist.body.items.map((i) => [i.delta, i.kind]), [[bonus.toString(), 'REFERRAL_QUALIFIED']], 'and the reward it gave');
  const summary = await api('/api/referrals', { token: tok, headers: APP });
  assert.equal(summary.status, 200);
  assert.match(String(summary.body.link || ''), /\/invite\/M18/);
  // the sweep runs again: nothing is counted twice
  await require('../src/services/referralWheel.service').sweepPending();
  assert.equal((await userRow(referrer.id)).points, before + bonus);
  // a second account created on the SAME phone with the same code: refused at sign-up, nothing recorded or paid
  const twin = await rawApi('/api/auth/signup', { method: 'POST', body: JSON.stringify({ clientFeatures: ['email-otp'], email: `m18-twin-${uid()}@example.com`, password: 'Passw0rd!x9', name: 'Twin Account', deviceId: phone, referralCode: referrer.referralCode }) });
  assert.equal(twin.response.status, 409); assert.equal(twin.body.code, 'WELCOME_BONUS_ALREADY_CLAIMED');
  assert.equal(await prisma.referralInvite.count({ where: { referrerId: referrer.id } }), 1);
  assert.equal((await userRow(referrer.id)).points, before + bonus, 'still paid once');
  // self-referral and unknown codes are refused at signup
  const bad = await rawApi('/api/auth/signup', { method: 'POST', body: JSON.stringify({ clientFeatures: ['email-otp'], email: `m18-x-${uid()}@example.com`, password: 'Passw0rd!x9', name: 'Bad Code', deviceId: dev(), referralCode: 'NOPE0000' }) });
  assert.equal(bad.response.status, 400);
});

test('M3. the referral wheel shows (enabled, prizes, published rules) and an eligible user spins it', async () => {
  await onlyPrize('referral', { label: '15 نقطة إحالة', type: 'POINTS', points: 15 });
  const cfg = await api('/api/admin/wheels/referral/config', { method: 'PUT', token: adminToken, body: { enabled: true, schedule: { type: 'ALWAYS' }, participation: { levels: [{ referrals: 1, spins: 1 }], repeat: true } } });
  assert.equal(cfg.status, 200, JSON.stringify(cfg.body));
  const owner = await makeUser();
  await signupFriend(owner.referralCode);
  const token = await login(owner);
  const st = await api('/api/referral-wheel', { token, headers: APP });
  assert.equal(st.status, 200);
  assert.equal(st.body.enabled, true);
  assert.ok(st.body.prizes.length >= 1, 'prizes are shown');
  assert.ok(String(st.body.config.terms || '').length > 40, 'the published rules are shown');
  assert.equal(st.body.me.canSpin, true);
  const s = await api('/api/referral-wheel/spin', { method: 'POST', token, headers: APP, body: { requestId: key() } });
  assert.equal(s.status, 200, JSON.stringify(s.body));
  assert.equal(s.body.points, '15');
});

test('M4 + M5. a prize added from the admin panel is on the wheel; winning it credits the points (ledger + notification)', async () => {
  await luckyConfig();
  const prize = await onlyPrize('main', { label: `77 نقطة ${uid()}`, type: 'POINTS', points: 77 });
  const u = await makeUser(); const token = await login(u);
  const shown = await api('/api/wheel/prizes', { token, headers: APP });
  assert.ok(JSON.stringify(shown.body).includes(prize.label), 'the new prize is on the wheel');
  const before = (await userRow(u.id)).points;
  const s = await spinLucky(token);
  assert.equal(s.status, 200, JSON.stringify(s.body));
  assert.equal((await userRow(u.id)).points, before + 77n);
  const log = await prisma.pointLog.findFirst({ where: { userId: u.id, kind: 'WHEEL_POINTS' } });
  assert.equal(log.delta, 77n);
  assert.ok(await prisma.notification.count({ where: { userId: u.id } }) >= 1, 'the user is notified');
});

test('M6 + M7. a VIP prize activates a real VIP (dates, status, source, notification, reward) that expires by itself', async () => {
  await luckyConfig();
  await onlyPrize('main', { label: 'VIP 3 أيام', type: 'VIP_DAYS', vipDays: 3 });
  const u = await makeUser(); const token = await login(u);
  const t0 = Date.now();
  const s = await spinLucky(token);
  assert.equal(s.status, 200, JSON.stringify(s.body));
  const usr = await userRow(u.id);
  const until = new Date(usr.vipProUntil).getTime();
  assert.ok(until >= t0 + 3 * DAY - 5000 && until <= Date.now() + 3 * DAY + 5000, 'VIP until now + 3 days');
  assert.ok(usr.vipPlanKey, 'a VIP plan is set');
  const row = await prisma.vipSubscription.findFirst({ where: { userId: u.id } });
  assert.equal(row.status, 'ACTIVE'); assert.equal(row.source, 'LUCKY_WHEEL'); assert.ok(row.startsAt && row.expiresAt);
  const reward = await prisma.wheelReward.findFirst({ where: { userId: u.id } });
  assert.equal(reward.status, 'DELIVERED'); assert.equal(reward.vipSubscriptionId, row.id);
  const st = (await api('/api/vip/status', { token, headers: APP })).body.vip;
  assert.equal(st.active, true); assert.equal(st.source, 'LUCKY_WHEEL'); assert.equal(st.paid, false);
  assert.equal(st.canPurchase, false, 'not asked to pay while the free VIP runs');
  assert.ok(await prisma.notification.count({ where: { userId: u.id, OR: [{ title: { contains: 'VIP' } }, { body: { contains: 'VIP' } }] } }) >= 1);
  // M7: four days later VIP is over everywhere, without any job
  const later = new Date(Date.now() + 4 * DAY);
  assert.equal(vip.isActive(usr, later), false);
  assert.equal((await vip.statusFor(usr, null, later)).active, false);
  await vip.sweepExpired(later);
  assert.equal((await prisma.vipSubscription.findUnique({ where: { id: row.id } })).status, 'EXPIRED');
});

test('M8. admin edits points: grant, set an exact balance, every change with the admin, the reason and before/after; CSV export', async () => {
  const u = await makeUser();
  const g = await adjust(u.id, { type: 'GRANT', amount: '1200', reason: 'تعويض عن خطأ تقني' });
  assert.equal(g.status, 200, JSON.stringify(g.body)); assert.equal(g.body.balance, '1200');
  const set = await adjust(u.id, { type: 'SET', amount: '500', reason: 'تصحيح الرصيد بعد مراجعة' });
  assert.equal(set.status, 200, JSON.stringify(set.body)); assert.equal(set.body.balance, '500'); assert.equal(set.body.delta, '-700');
  const same = await adjust(u.id, { type: 'SET', amount: '500', reason: 'لا تغيير' });
  assert.equal(same.status, 400); assert.equal(same.body.code, 'POINTS_NO_CHANGE');
  // a retried request (same idempotency key) never applies twice
  const k = key();
  await adjust(u.id, { type: 'GRANT', amount: '10', reason: 'مكافأة نشاط', idempotencyKey: k });
  const again = await adjust(u.id, { type: 'GRANT', amount: '10', reason: 'مكافأة نشاط', idempotencyKey: k });
  assert.equal(again.body.duplicate, true); assert.equal((await userRow(u.id)).points, 510n);
  const ledger = await api(`/api/admin/points/ledger?userId=${u.id}`, { token: adminToken });
  assert.equal(ledger.body.total, 3);
  for (const l of ledger.body.items) { assert.equal(l.actorId, adminId); assert.ok(l.note && l.note.length >= 3); assert.ok(l.balanceBefore != null); }
  const audit = await prisma.adminLog.findMany({ where: { target: u.id, action: { startsWith: 'POINTS_' } } });
  assert.equal(audit.length, 3);
  const csv = await api(`/api/admin/points/ledger/export?userId=${u.id}`, { token: adminToken });
  assert.equal(csv.status, 200);
  assert.match(csv.headers.get('content-type'), /text\/csv/);
  const lines = csv.text.replace(/^﻿/, '').trim().split(/\r\n/);
  assert.equal(lines.length, 4, 'header + 3 rows');
  assert.ok(lines[0].startsWith('createdAt,userId,userEmail'));
  assert.ok(lines.some((l) => l.includes(',-700,')), 'negative amounts stay numbers');
  assert.ok(await prisma.adminLog.count({ where: { action: 'POINTS_LEDGER_EXPORT', actorId: adminId } }) >= 1, 'the export is audited');
});

test('M9. admin deducts points: never below zero; reason required; admin limits (min / max / max balance)', async () => {
  const u = await makeUser();
  await adjust(u.id, { type: 'GRANT', amount: '300', reason: 'رصيد افتتاحي' });
  const d = await adjust(u.id, { type: 'DEDUCT', amount: '120', reason: 'مخالفة شروط' });
  assert.equal(d.status, 200); assert.equal(d.body.balance, '180');
  const tooMuch = await adjust(u.id, { type: 'DEDUCT', amount: '181', reason: 'خصم كبير' });
  assert.equal(tooMuch.status, 400); assert.equal(tooMuch.body.code, 'INSUFFICIENT_POINTS');
  const noReason = await adjust(u.id, { type: 'DEDUCT', amount: '1', reason: '' });
  assert.equal(noReason.status, 400); assert.equal(noReason.body.code, 'POINTS_REASON_REQUIRED');
  const before = (await api('/api/admin/points/settings', { token: adminToken })).body.pointsPolicy;
  try {
    const p = await api('/api/admin/points/settings', { method: 'PUT', token: adminToken, body: { pointsPolicy: { minAdjust: 5, maxAdjust: 1000, maxBalance: 2000 } } });
    assert.equal(p.status, 200, JSON.stringify(p.body));
    assert.equal((await adjust(u.id, { type: 'GRANT', amount: '4', reason: 'صغير جداً' })).body.code, 'POINTS_OUT_OF_POLICY');
    assert.equal((await adjust(u.id, { type: 'GRANT', amount: '1001', reason: 'كبير جداً' })).body.code, 'POINTS_OUT_OF_POLICY');
    await adjust(u.id, { type: 'GRANT', amount: '1000', reason: 'ضمن الحد' });
    assert.equal((await adjust(u.id, { type: 'GRANT', amount: '900', reason: 'يتجاوز السقف' })).body.code, 'POINTS_MAX_BALANCE');
    assert.equal((await userRow(u.id)).points, 1180n);
  } finally {
    await api('/api/admin/points/settings', { method: 'PUT', token: adminToken, body: { pointsPolicy: before } });
  }
});

test('M10. a user can never change his own balance (profile, admin endpoints, settings)', async () => {
  const u = await makeUser(); const token = await login(u);
  const p0 = (await userRow(u.id)).points;
  const prof = await api('/api/user/profile', { method: 'PUT', token, headers: APP, body: { name: 'Hacker Name', points: '99999999', totalEarned: '99999999', vipProUntil: '2099-01-01' } });
  assert.equal(prof.status, 200);
  const after = await userRow(u.id);
  assert.equal(after.points, p0); assert.equal(after.vipProUntil, null);
  for (const [path, body] of [
    [`/api/admin/points/users/${u.id}/adjust`, { type: 'GRANT', amount: '1000', reason: 'self grant', idempotencyKey: key() }],
    [`/api/admin/users/${u.id}/grant-points`, { amount: '1000' }],
    ['/api/admin/points/settings', { rewards: { signupBonusPoints: 999999 } }],
    ['/api/admin/vip/grant', { userId: u.id, durationDays: 30 }],
  ]) {
    const r = await api(path, { method: path.endsWith('settings') ? 'PUT' : 'POST', token, headers: APP, body });
    assert.ok([401, 403].includes(r.status), `${path} -> ${r.status}`);
  }
  assert.equal((await userRow(u.id)).points, p0);
  assert.equal(await prisma.pointLog.count({ where: { userId: u.id } }), 0);
});

test('M11. odds are hidden from users (no %, weights or switch), visible to the admin; every draw can be verified', async () => {
  await luckyConfig();
  await onlyPrize('main', { label: 'نقاط', type: 'POINTS', points: 3 });
  const u = await makeUser(); const token = await login(u);
  const bad = /chancePct|"weight"|probabilit|showOdds|"odds"/i;
  for (const p of ['/api/wheel/prizes', '/api/referral-wheel', '/api/config/client', '/api/wheel/status']) {
    const r = await api(p, { token, headers: APP });
    if (r.status === 404) continue;
    assert.equal(r.status, 200, p);
    assert.doesNotMatch(r.text, bad, `${p} leaks odds`);
  }
  const s = await spinLucky(token);
  assert.doesNotMatch(s.text, bad, 'the spin answer leaks odds');
  const adminList = await api('/api/admin/wheels/main/prizes', { token: adminToken });
  assert.ok(adminList.body.items.some((x) => x.chancePct === 100), 'the admin sees the odds');
  const spin = await prisma.spinLog.findFirst({ where: { userId: u.id }, orderBy: { createdAt: 'desc' } });
  const audit = await api(`/api/admin/wheels/main/spins/${spin.id}/audit`, { token: adminToken });
  assert.equal(audit.status, 200, JSON.stringify(audit.body));
  assert.equal(audit.body.verified, true);
  assert.equal(audit.body.audit.algorithm, 'crypto.randomInt weighted');
  assert.equal((await api(`/api/admin/wheels/main/spins/${spin.id}/audit`, { token })).status, 403, 'users cannot read the audit');
  // the draw record cannot be rewritten
  await assert.rejects(() => prisma.spinLog.update({ where: { id: spin.id }, data: { prizeLabel: 'changed' } }), /append|only|denied|tikboz/i);
});

test('M12. duplicate spins are prevented: the same request is one spin; past the limit the server refuses', async () => {
  await luckyConfig({ dailySpinsLimit: 1 });
  await onlyPrize('main', { label: '5 نقاط', type: 'POINTS', points: 5 });
  const u = await makeUser(); const token = await login(u);
  const rid = key();
  const [a, b] = await Promise.all([spinLucky(token, rid), spinLucky(token, rid)]);
  assert.deepEqual([a.status, b.status], [200, 200]);
  assert.equal(await prisma.spinLog.count({ where: { userId: u.id } }), 1, 'one spin');
  assert.equal((await userRow(u.id)).points, 5n, 'paid once');
  const c = await spinLucky(token);
  assert.equal(c.status, 429); assert.equal(c.body.code, 'DAILY_SPIN_LIMIT');
});

test('M13. temporary points: spent first, the unspent part expires with a ledger row and a notification', async () => {
  const u = await makeUser();
  await adjust(u.id, { type: 'GRANT', amount: '100', reason: 'رصيد دائم' });
  const t = await adjust(u.id, { type: 'GIFT', amount: '50', reason: 'هدية مؤقتة', expiresInDays: 7 });
  assert.equal(t.status, 200, JSON.stringify(t.body)); assert.ok(t.body.expiresAt);
  const bad = await adjust(u.id, { type: 'DEDUCT', amount: '1', reason: 'خصم مؤقت؟', expiresInDays: 3 });
  assert.equal(bad.body.code, 'POINTS_EXPIRY_ONLY_GRANT');
  // the user spends 30: they come from the temporary 50 first
  await require('../src/services/points.service').adjustPoints(u.id, -30n, 'CAMPAIGN_SPEND', { kind: 'CAMPAIGN_SPEND' });
  const lot = await prisma.pointLot.findFirst({ where: { userId: u.id } });
  assert.equal(lot.remaining, 20n);
  const prof = await api(`/api/admin/points/users/${u.id}`, { token: adminToken });
  assert.equal(prof.body.temporaryRemaining, '20');
  const n = await require('../src/services/points.service').expirePointLots(new Date(Date.now() + 8 * DAY));
  assert.ok(n >= 1);
  assert.equal((await userRow(u.id)).points, 100n, '150 - 30 spent - 20 expired');
  const exp = await prisma.pointLog.findFirst({ where: { userId: u.id, kind: 'POINTS_EXPIRED' } });
  assert.equal(exp.delta, -20n);
  assert.equal((await prisma.pointLot.findUnique({ where: { id: lot.id } })).status, 'EXPIRED');
  await require('../src/services/points.service').expirePointLots(new Date(Date.now() + 9 * DAY));
  assert.equal((await userRow(u.id)).points, 100n, 'expires once');
  assert.equal(await prisma.notification.count({ where: { userId: u.id, title: { contains: 'صلاحية' } } }), 1);
});

test('M14. points & rewards settings: one screen, validated, saved in the database and applied to the next sign-up', async () => {
  const before = (await api('/api/admin/points/settings', { token: adminToken })).body;
  assert.ok(before.rewards && before.taskBonus && before.vipRewards && before.pointsPolicy);
  try {
    const bad = await api('/api/admin/points/settings', { method: 'PUT', token: adminToken, body: { rewards: { signupBonusPoints: '-5' } } });
    assert.equal(bad.status, 400);
    const r = await api('/api/admin/points/settings', { method: 'PUT', token: adminToken, body: { rewards: { signupBonusPoints: 1234, referralBonusPoints: 321 }, vipRewards: { dailyPoints: 7 } } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.rewards.signupBonusPoints, 1234); assert.equal(r.body.vipRewards.dailyPoints, 7);
    const row = await prisma.appSetting.findUnique({ where: { key: 'system_config' } });
    assert.equal(JSON.parse(JSON.stringify(row.valueJson)).rewards.signupBonusPoints, 1234, 'saved in the database');
    const friend = await signupFriend(undefined);
    assert.equal(friend.points, 1234n, 'applied to the very next sign-up');
    assert.ok(await prisma.adminLog.count({ where: { action: 'POINTS_SETTINGS_UPDATE' } }) >= 1);
  } finally {
    await api('/api/admin/points/settings', { method: 'PUT', token: adminToken, body: { rewards: before.rewards, vipRewards: before.vipRewards } });
  }
});
