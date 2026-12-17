/**
 * TIKBOZ v1.9 — Google Play as the only payment method, on the REAL server (Express + PostgreSQL) over HTTP.
 * The Google Play Developer API is the labelled TEST DOUBLE of test/helpers/fakeGooglePlay.js (no real money in CI).
 *
 *   C1  only products ACTIVE in Play Console are offered; Play Console unreadable -> nothing is offered (fail closed)
 *   C2  offers: credited only while on sale and under the per-user limit, even with parallel purchases
 *   C3  scheduled sync without notifications: encrypted token, renewal / expiry re-read, refunds taken back once
 *   C4  old manual payments cannot be approved any more (purchases and VIP), only rejected; history is kept
 *   C5  the v1.9 catalog (migration) matches tools/play/catalog.json: same product ids and prices
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const http = require('node:http');
const bcrypt = require('bcrypt');
const { PrismaClient } = require('@prisma/client');
const gp = require('../src/services/googlePlay.service');
const { fakeGooglePlay, DAY } = require('./helpers/fakeGooglePlay');

const prisma = new PrismaClient();
let server; let baseUrl; let adminToken; let play;
const APP = { 'X-TIKBOZ-Features': 'email-otp,wheel-v2', 'X-TIKBOZ-Channel': 'play' };

async function api(p, { method = 'GET', body, token, headers = {} } = {}) {
  const res = await fetch(`${baseUrl}${p}`, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  let json = null; try { json = await res.json(); } catch (_) { json = null; }
  return { status: res.status, body: json };
}
const uid = () => crypto.randomBytes(4).toString('hex');
async function makeUser() {
  const id = uid();
  return prisma.user.create({ data: { email: `v19-${id}@example.com`, name: `V19 ${id}`, password: await bcrypt.hash('Passw0rd!x', 4), referralCode: `V19${id}`.toUpperCase(), emailVerified: true, deviceId: `v19-device-${id}`.padEnd(40, 'x') } });
}
async function login(u) {
  const r = await api('/api/auth/login', { method: 'POST', body: { email: u.email, password: 'Passw0rd!x', deviceId: u.deviceId }, headers: APP });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.accessToken;
}
const points = async (id) => (await prisma.user.findUnique({ where: { id } })).points;
async function makePackage() {
  return prisma.pointPackage.create({ data: { name: 'Pack', slug: `points_t${uid()}`, points: 1000n, bonusPoints: 0n, priceCents: 99, currency: 'USD', isActive: true } });
}
async function makeOffer(pkg, over = {}) {
  return prisma.offer.create({ data: { title: 'Deal', newPriceCents: 199, oldPriceCents: 499, packageId: pkg.id, pointsOverride: 5000n, playProductId: `offer_t${uid()}`, maxClaimsPerUser: 1, isActive: true, ...over } });
}
async function vipPlan() {
  const s = await require('../src/services/appSettings.service').getSettings();
  const plan = s.vipPro.plans.find((p) => p.enabled !== false);
  return { key: plan.key, productId: plan.productId || plan.key };
}

test.before(async () => {
  const app = require('../src/app');
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  const r = await api('/api/admin-panel/login', { method: 'POST', body: { email: process.env.SEED_ADMIN_EMAIL || 'admin@tikboz.test', password: process.env.SEED_ADMIN_PASSWORD || 'StrongTempAdminPassword_123' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  adminToken = r.body.accessToken;
});
test.beforeEach(() => { play = fakeGooglePlay(); gp.setApiClient(play.api); });
test.afterEach(() => gp.setApiClient(null));
test.after(async () => {
  await prisma.$disconnect();
  if (server) await new Promise((resolve) => server.close(() => resolve()));
});

test('C1. only products ACTIVE in Play Console are offered for sale; unreadable Play Console -> nothing (fail closed)', async () => {
  const u = await makeUser(); const token = await login(u);
  const on = await makePackage(); const draft = await makePackage(); const missing = await makePackage();
  const plan = await vipPlan();
  play.api.listCatalog = async () => ({
    inapp: [{ productId: on.slug, active: true }, { productId: draft.slug, active: false }],
    subs: [{ productId: plan.productId, active: true }],
  });
  const cfg = await api('/api/billing/google-play/config', { token, headers: APP });
  assert.equal(cfg.status, 200);
  assert.ok(cfg.body.inapp.includes(on.slug));
  assert.ok(!cfg.body.inapp.includes(draft.slug), 'a product not active in Play Console is not offered');
  assert.ok(!cfg.body.inapp.includes(missing.slug), 'a product missing in Play Console is not offered');
  assert.ok(cfg.body.unavailable.includes(draft.slug) && cfg.body.unavailable.includes(missing.slug));
  assert.ok(cfg.body.subs.includes(plan.productId));
  assert.equal(cfg.body.storeChecked, true);

  gp.setApiClient(play.api); // clears the cache
  play.api.listCatalog = async () => { throw Object.assign(new Error('Google Play API 503'), { code: 'GOOGLE_PLAY_API_ERROR' }); };
  const down = await api('/api/billing/google-play/config', { token, headers: APP });
  assert.equal(down.status, 200);
  assert.deepEqual(down.body.inapp, []); assert.deepEqual(down.body.subs, []);
  assert.equal(down.body.storeChecked, false);
});

test('C2. offers: credited only while on sale and within the per-user limit (parallel purchases too); refused ones are not consumed', async () => {
  const u = await makeUser(); const token = await login(u);
  const pkg = await makePackage();
  const offer = await makeOffer(pkg, { maxClaimsPerUser: 1 });
  const before = await points(u.id);
  const t1 = play.buyProduct(offer.playProductId, u.id); const t2 = play.buyProduct(offer.playProductId, u.id);
  const [a, b] = await Promise.all([t1, t2].map((t) => api('/api/billing/google-play/verify', { method: 'POST', token, headers: APP, body: { productId: offer.playProductId, purchaseToken: t, offerId: offer.id } })));
  const statuses = [a.status, b.status].sort();
  assert.deepEqual(statuses, [201, 409], JSON.stringify([a.body, b.body]));
  assert.equal([a, b].find((x) => x.status === 409).body.code, 'OFFER_LIMIT_REACHED');
  assert.equal(await points(u.id), before + 5000n, 'the offer is credited once');
  const refusedToken = a.status === 409 ? t1 : t2;
  assert.equal(play.product(refusedToken).consumptionState, 0, 'a refused purchase is not consumed: Google refunds it');

  const ended = await makeOffer(pkg, { endsAt: new Date(Date.now() - 2 * 3600 * 1000), maxClaimsPerUser: 5 });
  const t3 = play.buyProduct(ended.playProductId, u.id);
  const r3 = await api('/api/billing/google-play/verify', { method: 'POST', token, headers: APP, body: { productId: ended.playProductId, purchaseToken: t3, offerId: ended.id } });
  assert.equal(r3.status, 409); assert.equal(r3.body.code, 'OFFER_NOT_AVAILABLE');
  const off = await makeOffer(pkg, { isActive: false });
  const t4 = play.buyProduct(off.playProductId, u.id);
  const r4 = await api('/api/billing/google-play/verify', { method: 'POST', token, headers: APP, body: { productId: off.playProductId, purchaseToken: t4 } });
  assert.equal(r4.status, 409); assert.equal(r4.body.code, 'OFFER_NOT_AVAILABLE');
  const other = await makeUser();
  const mine = await makeOffer(pkg, { targetUserId: other.id, maxClaimsPerUser: 5 });
  const t5 = play.buyProduct(mine.playProductId, u.id);
  const r5 = await api('/api/billing/google-play/verify', { method: 'POST', token, headers: APP, body: { productId: mine.playProductId, purchaseToken: t5, offerId: mine.id } });
  assert.equal(r5.status, 409);
  assert.equal(await points(u.id), before + 5000n, 'nothing else credited');
  // an offer that just ended (inside the 1 h grace) is still honoured for a purchase started before the end
  const justEnded = await makeOffer(pkg, { endsAt: new Date(Date.now() - 10 * 60 * 1000), maxClaimsPerUser: 5 });
  const t6 = play.buyProduct(justEnded.playProductId, u.id);
  const r6 = await api('/api/billing/google-play/verify', { method: 'POST', token, headers: APP, body: { productId: justEnded.playProductId, purchaseToken: t6, offerId: justEnded.id } });
  assert.equal(r6.status, 201, JSON.stringify(r6.body));
});

test('C3. scheduled sync without RTDN: token stored encrypted; renewal and expiry re-read from Google; refunds taken back once', async () => {
  const u = await makeUser(); const token = await login(u);
  const plan = await vipPlan();
  const t = play.subscribe(plan.productId, u.id, { days: 1 });
  const r = await api('/api/billing/google-play/verify', { method: 'POST', token, headers: APP, body: { type: 'subs', planKey: plan.key, productId: plan.productId, purchaseToken: t } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const row = await prisma.vipSubscription.findFirst({ where: { userId: u.id, method: 'google_play' } });
  assert.ok(row.tokenEnc && !row.tokenEnc.includes(t), 'the raw token is never stored in clear');
  assert.equal(gp.openToken(row.tokenEnc), t);
  assert.notEqual(row.reference, t);

  // Google renewed it (no notification arrived): the sweep extends VIP
  const renewedTo = Date.now() + 31 * DAY;
  play.setSub(t, { expiry: renewedTo });
  const s1 = await gp.sweep(new Date(Date.now() + 23 * 3600 * 1000), { force: true }); // 1 h before the paid period ends
  assert.ok(s1.synced >= 1, JSON.stringify(s1));
  assert.equal(new Date((await prisma.vipSubscription.findUnique({ where: { id: row.id } })).expiresAt).getTime(), renewedTo);
  assert.equal(new Date((await prisma.user.findUnique({ where: { id: u.id } })).vipProUntil).getTime(), renewedTo);

  // a points purchase refunded on Google Play: the next sweep takes the points back, once
  const pkg = await makePackage();
  const pt = play.buyProduct(pkg.slug, u.id);
  const buy = await api('/api/billing/google-play/verify', { method: 'POST', token, headers: APP, body: { productId: pkg.slug, purchaseToken: pt, packageId: pkg.id } });
  assert.equal(buy.status, 201);
  const afterBuy = await points(u.id);
  play.void(pt, 0);
  const s2 = await gp.sweep(new Date(), { force: true });
  assert.equal(s2.refunded, 1, JSON.stringify(s2));
  assert.equal(await points(u.id), afterBuy - 1000n);
  const s3 = await gp.sweep(new Date(), { force: true });
  assert.equal(s3.refunded, 0, 'never refunded twice');
  assert.equal(await points(u.id), afterBuy - 1000n);

  // the subscription is refunded too: VIP revoked
  play.void(t, 1);
  const s4 = await gp.sweep(new Date(), { force: true });
  assert.equal(s4.revoked, 1);
  const revoked = await prisma.vipSubscription.findUnique({ where: { id: row.id } });
  assert.equal(revoked.status, 'CANCELLED'); assert.ok(revoked.revokedAt);

  // Google says it expired: the sweep ends it
  const u2 = await makeUser(); const token2 = await login(u2);
  const t2 = play.subscribe(plan.productId, u2.id, { days: 1 });
  await api('/api/billing/google-play/verify', { method: 'POST', token: token2, headers: APP, body: { type: 'subs', planKey: plan.key, productId: plan.productId, purchaseToken: t2 } });
  play.setSub(t2, { state: 'SUBSCRIPTION_STATE_EXPIRED', expiry: Date.now() + DAY, autoRenew: false });
  await gp.sweep(new Date(Date.now() + DAY + 60000), { force: true }); // the sweep that runs once the period is over
  const ended = await prisma.vipSubscription.findFirst({ where: { userId: u2.id, method: 'google_play' } });
  assert.equal(ended.status, 'EXPIRED');
});

test('C4. old manual payments: no approval any more (purchase or VIP), only rejection; the history rows stay', async () => {
  const u = await makeUser();
  const pkg = await makePackage();
  const legacy = await prisma.purchase.create({ data: { userId: u.id, packageId: pkg.id, pointsGiven: 1000n, priceCents: 99, currency: 'USD', method: 'baridimob', status: 'PENDING' } });
  const before = await points(u.id);
  const a = await api(`/api/admin/purchases/${legacy.id}/approve`, { method: 'POST', token: adminToken, body: {} });
  assert.equal(a.status, 410, JSON.stringify(a.body)); assert.equal(a.body.code, 'PAYMENT_METHOD_REMOVED');
  assert.equal(await points(u.id), before);
  const rj = await api(`/api/admin/purchases/${legacy.id}/reject`, { method: 'POST', token: adminToken, body: { reason: 'method removed' } });
  assert.equal(rj.status, 200, JSON.stringify(rj.body));
  assert.equal((await prisma.purchase.findUnique({ where: { id: legacy.id } })).status, 'REJECTED');
  const vipReq = await prisma.vipSubscription.create({ data: { userId: u.id, status: 'PENDING', method: 'manual_transfer', planKey: 'vip_monthly', priceCents: 499 } });
  const v = await api(`/api/vip/admin/${vipReq.id}/action`, { method: 'POST', token: adminToken, body: { decision: 'APPROVED' } });
  assert.equal(v.status, 410, JSON.stringify(v.body));
  assert.equal((await prisma.user.findUnique({ where: { id: u.id } })).vipProUntil, null);
  for (const [p, body] of [['/api/packages/buy', { packageId: pkg.id }], ['/api/vip/subscribe', {}], ['/api/packages/paypal/create-order', {}]]) {
    const r = await api(p, { method: 'POST', token: adminToken, body });
    assert.equal(r.status, 410, `${p} ${JSON.stringify(r.body)}`);
  }
});

test('C5. the v1.9 migration sells exactly the products of tools/play/catalog.json (ids, prices, points)', () => {
  const cat = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'tools', 'play', 'catalog.json'), 'utf8'));
  const sql = fs.readFileSync(path.join(__dirname, '..', 'prisma', 'migrations', '20261217120000_tikboz_v19_play_catalog', 'migration.sql'), 'utf8');
  const cents = (p) => Math.round(Number(p) * 100);
  for (const p of cat.points) assert.ok(sql.includes(`'${p.productId}', ${cents(p.priceUsd)}, 'USD', ${p.points}, ${p.bonusPoints}`), p.productId);
  for (const o of cat.offers) assert.ok(sql.includes(`${cents(o.priceUsd)}, `) && sql.includes(`${o.points}, '${o.productId}'`), o.productId);
  for (const v of cat.vip) assert.ok(sql.includes(`"key": "${v.productId}"`) && sql.includes(`"priceCents": ${cents(v.priceUsd)}`), v.productId);
  const defaults = require('../src/services/appSettings.service').DEFAULT_SETTINGS || null;
  if (defaults) assert.deepEqual(defaults.vipPro.plans.map((p) => p.key), cat.vip.map((v) => v.productId));
  const generated = require('child_process').execFileSync(process.execPath, [path.join(__dirname, '..', '..', 'tools', 'play', 'catalog-sql.mjs')], { encoding: 'utf8' });
  assert.equal(generated, sql, 'the migration is exactly what tools/play/catalog-sql.mjs generates from catalog.json');
  const ids = [...cat.points, ...cat.offers, ...cat.vip].map((x) => x.productId);
  assert.equal(new Set(ids).size, ids.length, 'every product id is unique');
  for (const id of ids) assert.match(id, /^[a-z0-9][a-z0-9_.]{0,138}$/, `${id} is a valid Google Play product id`);
});

test('C6. admin: every product with its Play Console state; a subscription can be re-read from Google on demand', async () => {
  const pkg = await makePackage();
  play.api.listCatalog = async () => ({ inapp: [{ productId: pkg.slug, active: true, states: ['ACTIVE'] }, { productId: 'old_unused', active: false, states: ['INACTIVE'] }], subs: [] });
  const r = await api('/api/admin/payments/play-catalog/refresh', { method: 'POST', token: adminToken, body: {} });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const row = r.body.rows.find((x) => x.productId === pkg.slug);
  assert.equal(row.play, 'ACTIVE'); assert.equal(row.onSale, true);
  const vipRow = r.body.rows.find((x) => x.kind === 'vip' && x.enabled);
  assert.equal(vipRow.play, 'MISSING'); assert.equal(vipRow.onSale, false);
  assert.deepEqual(r.body.unusedInPlay.map((x) => x.productId), ['old_unused']);
  const anon = await api('/api/admin/payments/play-catalog');
  assert.equal(anon.status, 401);

  const u = await makeUser(); const token = await login(u);
  const plan = await vipPlan();
  const t = play.subscribe(plan.productId, u.id, { days: 30 });
  await api('/api/billing/google-play/verify', { method: 'POST', token, headers: APP, body: { type: 'subs', planKey: plan.key, productId: plan.productId, purchaseToken: t } });
  const sub = await prisma.vipSubscription.findFirst({ where: { userId: u.id, method: 'google_play' } });
  play.setSub(t, { autoRenew: false, state: 'SUBSCRIPTION_STATE_CANCELED' });
  const s = await api(`/api/admin/payments/play-subscriptions/${sub.id}/sync`, { method: 'POST', token: adminToken, body: {} });
  assert.equal(s.status, 200, JSON.stringify(s.body));
  const after = await prisma.vipSubscription.findUnique({ where: { id: sub.id } });
  assert.equal(after.autoRenewing, false); assert.equal(after.status, 'ACTIVE', 'cancelled renewal keeps VIP until the end of the paid period');
});

test('C7. admin: the Google Play key check tells allowed from denied, read-only', async () => {
  const ok = await api('/api/admin/payments/play-permissions', { token: adminToken });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.configured, true);
  assert.ok(ok.body.checks.length >= 4);
  const denied = (e) => { const x = new Error('Google Play API 403'); x.data = { status: 403 }; throw x; };
  const invalid = () => { const x = new Error('Google Play API 400'); x.data = { status: 400 }; throw x; };
  gp.setApiClient({ ...play.api, getProduct: invalid, getSubscription: invalid, listVoided: denied, listCatalog: async () => ({ inapp: [], subs: [] }) });
  const r = await api('/api/admin/payments/play-permissions', { token: adminToken });
  assert.equal(r.body.ok, false);
  const by = Object.fromEntries(r.body.checks.map((c) => [c.name, c.result]));
  assert.equal(by['verify a one-time purchase'], 'ALLOWED');
  assert.equal(by['verify a subscription'], 'ALLOWED');
  assert.equal(by['read refunds (voided purchases)'], 'DENIED');
  assert.equal(by['read store products'], 'ALLOWED');
  const noAuth = await api('/api/admin/payments/play-permissions');
  assert.ok([401, 403].includes(noAuth.status));
});
