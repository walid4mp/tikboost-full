/**
 * TIKBOZ v1.6 — real PostgreSQL + real HTTP API (runs in CI: GitHub Actions "postgres:16" service, after
 * `prisma migrate reset` + seed). Proves what the in-memory tests cannot:
 *   - the append-only database triggers on PointLog / ReferralAdjustment / AdminLog,
 *   - unique keys that make double crediting impossible (idempotency key, providerRef),
 *   - concurrent point grants on a real database (no lost update),
 *   - the admin API end to end with the seeded Super Admin (points, referrals 20 + 10 = 30, maintenance gate).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const http = require('node:http');
const bcrypt = require('bcrypt');
const { PrismaClient } = require('@prisma/client');

const prisma = new PrismaClient();
let server;
let baseUrl;
let adminToken;

async function api(path, { method = 'GET', body, token } = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let json = null;
  try { json = await res.json(); } catch (_) { json = null; }
  return { status: res.status, body: json };
}
const uid = () => crypto.randomBytes(4).toString('hex');
async function makeUser(over = {}) {
  const id = uid();
  return prisma.user.create({ data: { email: `v16-${id}@example.com`, name: `V16 ${id}`, password: await bcrypt.hash('Passw0rd!x', 4), referralCode: `V16${id}`.toUpperCase(), emailVerified: true, deviceId: `v16-device-${id}`.padEnd(40, 'x'), ...over } });
}
const key = () => `it-${uid()}${uid()}`;

test.before(async () => {
  const app = require('../src/app');
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  const login = await api('/api/admin-panel/login', { method: 'POST', body: { email: process.env.SEED_ADMIN_EMAIL || 'admin@tikboz.test', password: process.env.SEED_ADMIN_PASSWORD || 'StrongTempAdminPassword_123' } });
  assert.equal(login.status, 200, `admin login: ${JSON.stringify(login.body)}`);
  adminToken = login.body.accessToken;
  assert.ok(login.body.admin.effectivePermissions.includes('password_reset_reveal'), 'seeded Super Admin has every permission');
});

test.after(async () => {
  await prisma.$disconnect();
  if (server) await new Promise((resolve) => server.close(() => resolve()));
});

test('PG 1. ledger rows cannot be changed or deleted (database trigger), even by the application user', async () => {
  const u = await makeUser();
  const { adjustPoints } = require('../src/services/points.service');
  const r = await adjustPoints(u.id, 5n, 'ADMIN_GRANT', { kind: 'ADMIN_GRANT', idempotencyKey: key() });
  const logId = r._log.id;
  await assert.rejects(() => prisma.$executeRaw`UPDATE "PointLog" SET "delta" = 999 WHERE "id" = ${logId}`, /append-only/);
  await assert.rejects(() => prisma.$executeRaw`DELETE FROM "PointLog" WHERE "id" = ${logId}`, /append-only/);
  const row = await prisma.pointLog.findUnique({ where: { id: logId } });
  assert.equal(row.delta, 5n);
});

test('PG 2. 25 concurrent grants on a real database -> exact balance; a reused key pays once', async () => {
  const u = await makeUser();
  const { adjustPoints } = require('../src/services/points.service');
  await Promise.all(Array.from({ length: 25 }, () => adjustPoints(u.id, 2n, 'ADMIN_GRANT', { idempotencyKey: key() })));
  const k = key();
  await Promise.all([adjustPoints(u.id, 100n, 'ADMIN_GRANT', { idempotencyKey: k }), adjustPoints(u.id, 100n, 'ADMIN_GRANT', { idempotencyKey: k })]);
  const fresh = await prisma.user.findUnique({ where: { id: u.id } });
  assert.equal(fresh.points, 150n);
  assert.equal(await prisma.pointLog.count({ where: { userId: u.id } }), 26);
});

test('PG 3. a provider payment reference can be used by only one purchase', async () => {
  const u = await makeUser();
  const pkg = await prisma.pointPackage.create({ data: { name: `pkg ${uid()}`, slug: `pkg-${uid()}`, priceCents: 100, points: 10n } });
  const ref = `paypal:CAP-${uid()}`;
  await prisma.purchase.create({ data: { userId: u.id, packageId: pkg.id, pointsGiven: 10n, priceCents: 100, currency: 'USD', method: 'paypal', providerRef: ref } });
  await assert.rejects(() => prisma.purchase.create({ data: { userId: u.id, packageId: pkg.id, pointsGiven: 10n, priceCents: 100, currency: 'USD', method: 'paypal', providerRef: ref } }), (e) => e.code === 'P2002');
});

test('PG 4. admin API: individual +5 / custom 100 / deduct with reason; ledger shows before/after + admin', async () => {
  const u = await makeUser();
  const add5 = await api(`/api/admin/points/users/${u.id}/adjust`, { method: 'POST', token: adminToken, body: { type: 'GRANT', amount: 5, reason: 'CI +5', idempotencyKey: key(), notify: false } });
  assert.equal(add5.status, 200, JSON.stringify(add5.body));
  const add100 = await api(`/api/admin/points/users/${u.id}/adjust`, { method: 'POST', token: adminToken, body: { type: 'GIFT', amount: '100', reason: 'CI gift', idempotencyKey: key(), notify: false } });
  assert.equal(add100.body.balance, '105');
  const ded = await api(`/api/admin/points/users/${u.id}/adjust`, { method: 'POST', token: adminToken, body: { type: 'DEDUCT', amount: 5, reason: 'CI correction', idempotencyKey: key(), notify: false } });
  assert.equal(ded.body.log.balanceBefore, '105');
  assert.equal(ded.body.log.balanceAfter, '100');
  const noReason = await api(`/api/admin/points/users/${u.id}/adjust`, { method: 'POST', token: adminToken, body: { type: 'GRANT', amount: 5, reason: '', idempotencyKey: key() } });
  assert.equal(noReason.status, 400);
  const profile = await api(`/api/admin/points/users/${u.id}`, { token: adminToken });
  assert.equal(profile.body.user.points, '100');
  assert.equal(profile.body.logs.length, 3);
  assert.ok(profile.body.logs.every((l) => l.actor && l.actor.id));
  // the user sees the new balance from the server
  const userLogin = await api('/api/auth/login', { method: 'POST', body: { email: u.email, password: 'Passw0rd!x', deviceId: u.deviceId } });
  assert.equal(userLogin.status, 200, JSON.stringify(userLogin.body));
  const me = await api('/api/auth/me', { token: userLogin.body.accessToken });
  assert.equal(String(me.body.user.points), '100');
});

test('PG 5. referrals: 20 real + admin adds 10 -> 30 in the admin API and in the app API; no fake user; log is append-only', async () => {
  const owner = await makeUser();
  for (let i = 0; i < 20; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    const f = await makeUser({ referredById: owner.id });
    // eslint-disable-next-line no-await-in-loop
    await prisma.referralInvite.create({ data: { referrerId: owner.id, refereeId: f.id, status: 'QUALIFIED', qualifiedAt: new Date() } });
  }
  const usersBefore = await prisma.user.count();
  const adj = await api(`/api/admin/referrals/users/${owner.id}/adjust`, { method: 'POST', token: adminToken, body: { op: 'ADD', amount: 10, reason: 'CI referral adjustment', idempotencyKey: key() } });
  assert.equal(adj.status, 200, JSON.stringify(adj.body));
  assert.equal(adj.body.adjustment.countBefore, 20);
  assert.equal(adj.body.adjustment.countAfter, 30);
  const view = await api(`/api/admin/referrals/users/${owner.id}`, { token: adminToken });
  assert.equal(view.body.stats.successfulCount, 30);
  const login = await api('/api/auth/login', { method: 'POST', body: { email: owner.email, password: 'Passw0rd!x', deviceId: owner.deviceId } });
  const app = await api('/api/referrals', { token: login.body.accessToken });
  assert.equal(app.body.successful, 30);
  assert.equal(app.body.friends, 30);
  assert.equal(await prisma.user.count(), usersBefore, 'no fake user created');
  const row = await prisma.referralAdjustment.findFirst({ where: { userId: owner.id } });
  await assert.rejects(() => prisma.$executeRaw`UPDATE "ReferralAdjustment" SET "delta" = 1000 WHERE "id" = ${row.id}`, /append-only/);
});

test('PG 6. maintenance: the API answers 503 to users, admins keep working, app state shows it; switching off restores access', async () => {
  const u = await makeUser();
  const login = await api('/api/auth/login', { method: 'POST', body: { email: u.email, password: 'Passw0rd!x', deviceId: u.deviceId } });
  const userToken = login.body.accessToken;
  try {
    const on = await api('/api/admin/maintenance', { method: 'PUT', token: adminToken, body: { enabled: true, mode: 'FULL', endsAt: new Date(Date.now() + 3600000).toISOString(), messageAr: 'صيانة CI' } });
    assert.equal(on.status, 200, JSON.stringify(on.body));
    await new Promise((r) => setTimeout(r, 5200)); // the gate caches settings for 5 s
    const blocked = await api('/api/tasks/feed', { token: userToken });
    assert.equal(blocked.status, 503);
    assert.equal(blocked.body.code, 'MAINTENANCE');
    const state = await api('/api/app/state?build=13', { token: userToken });
    assert.equal(state.body.maintenance.active, true);
    assert.equal(state.body.maintenance.messageAr, 'صيانة CI');
    const adminStill = await api('/api/admin/maintenance', { token: adminToken });
    assert.equal(adminStill.status, 200);
  } finally {
    const off = await api('/api/admin/maintenance', { method: 'PUT', token: adminToken, body: { enabled: false } });
    assert.equal(off.status, 200);
  }
  await new Promise((r) => setTimeout(r, 5200));
  const again = await api('/api/tasks/feed', { token: userToken });
  assert.notEqual(again.status, 503);
  const history = await api('/api/admin/maintenance/history', { token: adminToken });
  assert.ok(history.body.items.some((h) => h.action === 'MAINTENANCE_ON'));
  assert.ok(history.body.items.some((h) => h.action === 'MAINTENANCE_OFF'));
});

test('PG 7. legal links default to the official TIKBOZ pages in the public config', async () => {
  const cfg = await api('/api/config/client');
  assert.equal(cfg.body.config.app.privacyUrl, 'https://whsto.com/tikboz/privacy/');
  assert.equal(cfg.body.config.app.termsUrl, 'https://whsto.com/tikboz/terms/');
});
