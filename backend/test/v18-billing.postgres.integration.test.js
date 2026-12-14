/**
 * TIKBOZ v1.8 — Google Play Billing on the REAL server (Express app + PostgreSQL), end to end over HTTP.
 *
 * The Google Play Developer API itself is replaced by a clearly labelled TEST DOUBLE (test/helpers/fakeGooglePlay.js):
 * CI has no Play Console and no real money. Everything else is real: routes, auth, verification code, database
 * constraints, ledger, VIP layout, RTDN authentication and de-duplication.
 *
 *   B1  points purchase verified by the server, credited once, consumed (buyable again); duplicates / replays
 *   B2  a token bought for another TIKBOZ account (obfuscatedAccountId) or already used by another user is refused
 *   B3  pending / cancelled / unknown purchases credit nothing
 *   B4  VIP subscription: activation with source PLAY, start/end, auto-renew, acknowledgement
 *   B5  restore purchases: re-links, credits an unconsumed purchase once, never twice
 *   B6  RTDN renew / cancel / on-hold / recover / expire (state always re-read from Google)
 *   B7  RTDN authentication (shared token, Google OIDC JWT) and duplicate messages
 *   B8  refund (voided purchase): points taken back once; VIP revoked; forged voided message refused
 *   B9  wheel VIP days won during a Play subscription are kept after renewals and start at once after a refund
 *   B10 upgrade (linkedPurchaseToken) ends the replaced subscription
 *   B11 removed payment methods answer 410; payment settings say Google Play only
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const http = require('node:http');
const bcrypt = require('bcrypt');
const { PrismaClient } = require('@prisma/client');
const env = require('../src/config/env');
const gp = require('../src/services/googlePlay.service');
const vip = require('../src/services/vip.service');
const { fakeGooglePlay, pushBody, DAY } = require('./helpers/fakeGooglePlay');

const prisma = new PrismaClient();
let server; let baseUrl; let adminToken; let play;
const APP = { 'X-TIKBOZ-Features': 'email-otp,wheel-v2', 'X-TIKBOZ-Channel': 'play' };
const RTDN_TOKEN = crypto.randomBytes(24).toString('hex');

async function api(p, { method = 'GET', body, token, headers = {} } = {}) {
  const res = await fetch(`${baseUrl}${p}`, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  let json = null; try { json = await res.json(); } catch (_) { json = null; }
  return { status: res.status, body: json };
}
const uid = () => crypto.randomBytes(4).toString('hex');
async function makeUser() {
  const id = uid();
  return prisma.user.create({ data: { email: `v18-${id}@example.com`, name: `V18 ${id}`, password: await bcrypt.hash('Passw0rd!x', 4), referralCode: `V18${id}`.toUpperCase(), emailVerified: true, deviceId: `v18-device-${id}`.padEnd(40, 'x') } });
}
async function login(u) {
  const r = await api('/api/auth/login', { method: 'POST', body: { email: u.email, password: 'Passw0rd!x', deviceId: u.deviceId }, headers: APP });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.accessToken;
}
const points = async (id) => (await prisma.user.findUnique({ where: { id } })).points;
const userRow = (id) => prisma.user.findUnique({ where: { id } });
const rtdn = (notification, messageId) => api(`/api/billing/google-play/rtdn?token=${RTDN_TOKEN}`, { method: 'POST', body: pushBody({ packageName: env.GOOGLE_PLAY_PACKAGE_NAME, ...notification }, messageId) });
let pkgSeq = 0;
async function makePackage(pointsN = 500n, bonus = 50n) {
  pkgSeq += 1;
  return prisma.pointPackage.create({ data: { name: `Pack ${pkgSeq}`, slug: `tikboz_points_${uid()}`, points: pointsN, bonusPoints: bonus, priceCents: 199, currency: 'USD', isActive: true } });
}
async function vipPlan() {
  const s = await require('../src/services/appSettings.service').getSettings();
  const plan = s.vipPro.plans.find((p) => p.enabled !== false);
  return { key: plan.key, productId: plan.productId || plan.key };
}

test.before(async () => {
  Object.assign(env, { GOOGLE_PLAY_RTDN_TOKEN: RTDN_TOKEN });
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
  Object.assign(env, { GOOGLE_PLAY_RTDN_TOKEN: '', GOOGLE_PLAY_RTDN_AUDIENCE: '' });
  await prisma.$disconnect();
  if (server) await new Promise((resolve) => server.close(() => resolve()));
});

test('B1. points purchase: verified with Google, credited once, consumed; a replay or a double tap never credits twice', async () => {
  const u = await makeUser(); const token = await login(u);
  const pkg = await makePackage(500n, 50n);
  const cfg = await api('/api/billing/google-play/config', { token, headers: APP });
  assert.equal(cfg.status, 200);
  assert.ok(cfg.body.inapp.includes(pkg.slug));
  assert.equal(cfg.body.billingAccountId, gp.billingAccountId(u.id));
  assert.match(cfg.body.billingAccountId, /^[0-9a-f]{64}$/);
  assert.notEqual(cfg.body.billingAccountId, u.id, 'the user id itself is never sent to Google');

  const before = await points(u.id);
  const t = play.buyProduct(pkg.slug, u.id);
  const [a, b] = await Promise.all([
    api('/api/billing/google-play/verify', { method: 'POST', token, headers: APP, body: { productId: pkg.slug, purchaseToken: t, packageId: pkg.id } }),
    api('/api/billing/google-play/verify', { method: 'POST', token, headers: APP, body: { productId: pkg.slug, purchaseToken: t, packageId: pkg.id } }),
  ]);
  assert.deepEqual([a.status, b.status].sort(), [200, 201], JSON.stringify([a.body, b.body]));
  assert.equal(await points(u.id), before + 550n, 'credited exactly once');
  const p = await prisma.purchase.findFirst({ where: { userId: u.id, method: 'google_play' } });
  assert.equal(p.status, 'APPROVED');
  assert.equal(p.reference, gp.tokenHash(t)); assert.ok(!String(p.reference).includes(t), 'the raw token is never stored');
  assert.equal(JSON.parse(p.notes).finish, 'CONSUMED');
  assert.equal(play.product(t).consumptionState, 1, 'consumed on Google -> the package can be bought again');
  const ledger = await prisma.pointLog.findMany({ where: { userId: u.id, refType: 'Purchase', refId: p.id } });
  assert.equal(ledger.length, 1); assert.equal(ledger[0].delta, 550n);
  // legacy alias (older app builds) answers the same, still once
  const legacy = await api('/api/packages/google-play/verify', { method: 'POST', token, headers: APP, body: { productId: pkg.slug, purchaseToken: t, packageId: pkg.id } });
  assert.equal(legacy.status, 200); assert.equal(legacy.body.alreadyProcessed, true);
  // a second, new purchase of the same package is a new credit
  const t2 = play.buyProduct(pkg.slug, u.id);
  const c = await api('/api/billing/google-play/verify', { method: 'POST', token, headers: APP, body: { productId: pkg.slug, purchaseToken: t2 } });
  assert.equal(c.status, 201, JSON.stringify(c.body));
  assert.equal(await points(u.id), before + 1100n);
  const notes = await prisma.notification.findMany({ where: { userId: u.id, title: { contains: 'النقاط' } } });
  assert.ok(notes.length >= 2, 'the user is notified');
});

test('B2. a purchase made for another TIKBOZ account, or already credited to another user, is refused', async () => {
  const owner = await makeUser(); const thief = await makeUser();
  const tOwner = await login(owner); const tThief = await login(thief);
  const pkg = await makePackage();
  const t = play.buyProduct(pkg.slug, owner.id);
  const stolen = await api('/api/billing/google-play/verify', { method: 'POST', token: tThief, headers: APP, body: { productId: pkg.slug, purchaseToken: t } });
  assert.equal(stolen.status, 409); assert.equal(stolen.body.code, 'PURCHASE_ACCOUNT_MISMATCH');
  assert.equal(await points(thief.id), 0n);
  const ok = await api('/api/billing/google-play/verify', { method: 'POST', token: tOwner, headers: APP, body: { productId: pkg.slug, purchaseToken: t } });
  assert.equal(ok.status, 201);
  // an old purchase without obfuscatedAccountId, already credited to its owner, cannot be re-used by someone else
  const t2 = play.buyProduct(pkg.slug, null, { bindAccount: false });
  assert.equal((await api('/api/billing/google-play/verify', { method: 'POST', token: tOwner, headers: APP, body: { productId: pkg.slug, purchaseToken: t2 } })).status, 201);
  const reuse = await api('/api/billing/google-play/verify', { method: 'POST', token: tThief, headers: APP, body: { productId: pkg.slug, purchaseToken: t2 } });
  assert.equal(reuse.status, 409); assert.equal(reuse.body.code, 'PURCHASE_ALREADY_CLAIMED');
  // a v1.7 build passed the package id as applicationUserName: not a TIKBOZ billing id, so it binds nothing — the
  // purchase is credited to the first account that verifies it and stays single-use
  const t3 = play.buyProduct(pkg.slug, null, { accountId: pkg.id });
  assert.equal((await api('/api/packages/google-play/verify', { method: 'POST', token: tOwner, headers: APP, body: { packageId: pkg.id, productId: pkg.slug, purchaseToken: t3 } })).status, 201);
  assert.equal((await api('/api/billing/google-play/verify', { method: 'POST', token: tThief, headers: APP, body: { productId: pkg.slug, purchaseToken: t3 } })).body.code, 'PURCHASE_ALREADY_CLAIMED');
  assert.equal(await points(thief.id), 0n);
  // a product id that is not one of our active packages
  const wrong = await api('/api/billing/google-play/verify', { method: 'POST', token: tOwner, headers: APP, body: { productId: 'not_ours', purchaseToken: play.buyProduct('not_ours', owner.id) } });
  assert.equal(wrong.status, 400); assert.equal(wrong.body.code, 'PRODUCT_MISMATCH');
});

test('B3. pending, cancelled or unknown purchases credit nothing (the app result alone is never trusted)', async () => {
  const u = await makeUser(); const token = await login(u);
  const pkg = await makePackage();
  const pending = await api('/api/billing/google-play/verify', { method: 'POST', token, headers: APP, body: { productId: pkg.slug, purchaseToken: play.buyProduct(pkg.slug, u.id, { state: 2 }) } });
  assert.equal(pending.status, 202); assert.equal(pending.body.status, 'PENDING');
  const cancelled = await api('/api/billing/google-play/verify', { method: 'POST', token, headers: APP, body: { productId: pkg.slug, purchaseToken: play.buyProduct(pkg.slug, u.id, { state: 1 }) } });
  assert.equal(cancelled.status, 400); assert.equal(cancelled.body.code, 'PURCHASE_NOT_VERIFIED');
  const forged = await api('/api/billing/google-play/verify', { method: 'POST', token, headers: APP, body: { productId: pkg.slug, purchaseToken: 'made-up-token-from-a-modified-app' } });
  assert.equal(forged.status, 400); assert.equal(forged.body.code, 'PURCHASE_NOT_VERIFIED');
  assert.equal(await points(u.id), 0n);
  assert.equal(await prisma.purchase.count({ where: { userId: u.id } }), 0);
});

test('B4. VIP subscription: activated from Google data (source PLAY, period, auto-renew), acknowledged, shown as paid', async () => {
  const u = await makeUser(); const token = await login(u);
  const plan = await vipPlan();
  const t = play.subscribe(plan.productId, u.id, { days: 30 });
  const r = await api('/api/billing/google-play/verify', { method: 'POST', token, headers: APP, body: { type: 'subs', planKey: plan.key, productId: plan.productId, purchaseToken: t } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const row = await prisma.vipSubscription.findFirst({ where: { userId: u.id } });
  assert.equal(row.source, 'PLAY'); assert.equal(row.status, 'ACTIVE'); assert.equal(row.method, 'google_play');
  assert.equal(row.storeState, 'SUBSCRIPTION_STATE_ACTIVE'); assert.equal(row.autoRenewing, true);
  assert.ok(row.orderId.startsWith('GPA.')); assert.equal(row.productId, plan.productId);
  assert.equal(new Date((await userRow(u.id)).vipProUntil).getTime(), new Date(play.sub(t).lineItems[0].expiryTime).getTime());
  assert.equal(play.sub(t).acknowledgementState, 'ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED');
  const st = await api('/api/vip/status', { token, headers: APP });
  assert.equal(st.body.vip.active, true); assert.equal(st.body.vip.source, 'PLAY'); assert.equal(st.body.vip.paid, true);
  assert.equal(st.body.vip.canPurchase, false);
  // an expired subscription token never activates VIP
  const u2 = await makeUser(); const token2 = await login(u2);
  const old = play.subscribe(plan.productId, u2.id, { start: new Date(Date.now() - 40 * DAY), days: 30, state: 'SUBSCRIPTION_STATE_EXPIRED' });
  const bad = await api('/api/billing/google-play/verify', { method: 'POST', token: token2, headers: APP, body: { type: 'subs', planKey: plan.key, productId: plan.productId, purchaseToken: old } });
  assert.equal(bad.status, 400); assert.equal(bad.body.code, 'VIP_SUBSCRIPTION_INACTIVE');
  assert.equal((await userRow(u2.id)).vipProUntil, null);
});

test('B5. restore purchases: an unconsumed points purchase is credited once, the subscription re-linked; never twice', async () => {
  const u = await makeUser(); const token = await login(u);
  const pkg = await makePackage(300n, 0n);
  const plan = await vipPlan();
  const tp = play.buyProduct(pkg.slug, u.id); // e.g. the app was killed before it reached the server
  const ts = play.subscribe(plan.productId, u.id);
  const body = { purchases: [{ productId: pkg.slug, purchaseToken: tp, type: 'inapp' }, { productId: plan.productId, purchaseToken: ts, type: 'subs' }] };
  const r1 = await api('/api/billing/google-play/restore', { method: 'POST', token, headers: APP, body });
  assert.equal(r1.status, 200, JSON.stringify(r1.body));
  assert.equal(r1.body.restored, 2);
  assert.equal(await points(u.id), 300n);
  assert.ok(new Date((await userRow(u.id)).vipProUntil) > new Date());
  const r2 = await api('/api/billing/google-play/restore', { method: 'POST', token, headers: APP, body });
  assert.equal(r2.body.results[0].status, 'ALREADY_PROCESSED');
  assert.equal(await points(u.id), 300n, 'restore twice = credited once');
  assert.equal(await prisma.vipSubscription.count({ where: { userId: u.id } }), 1);
  // another TIKBOZ account cannot restore them
  const other = await makeUser(); const tOther = await login(other);
  const r3 = await api('/api/billing/google-play/restore', { method: 'POST', token: tOther, headers: APP, body });
  assert.deepEqual(r3.body.results.map((x) => x.ok), [false, false]);
  assert.equal(await points(other.id), 0n);
});

test('B6. RTDN: renewal extends, cancel keeps VIP to the end of the paid period, on-hold stops it, recovery and expiry', async () => {
  const u = await makeUser(); const token = await login(u);
  const plan = await vipPlan();
  const t = play.subscribe(plan.productId, u.id, { days: 30 });
  await api('/api/billing/google-play/verify', { method: 'POST', token, headers: APP, body: { type: 'subs', planKey: plan.key, productId: plan.productId, purchaseToken: t } });
  const end1 = new Date(play.sub(t).lineItems[0].expiryTime).getTime();

  // RENEWED (2): Google now says +30 days
  play.setSub(t, { expiry: end1 + 30 * DAY });
  const ren = await rtdn({ subscriptionNotification: { version: '1.0', notificationType: 2, purchaseToken: t, subscriptionId: plan.productId } });
  assert.equal(ren.status, 200, JSON.stringify(ren.body)); assert.equal(ren.body.status, 'PROCESSED');
  assert.equal(new Date((await userRow(u.id)).vipProUntil).getTime(), end1 + 30 * DAY);
  // CANCELED (3): auto-renew off, VIP stays until the end of the paid period
  play.setSub(t, { state: 'SUBSCRIPTION_STATE_CANCELED', autoRenew: false });
  await rtdn({ subscriptionNotification: { version: '1.0', notificationType: 3, purchaseToken: t, subscriptionId: plan.productId } });
  let row = await prisma.vipSubscription.findFirst({ where: { userId: u.id } });
  assert.equal(row.status, 'ACTIVE'); assert.equal(row.autoRenewing, false); assert.equal(row.storeState, 'SUBSCRIPTION_STATE_CANCELED');
  assert.equal(new Date((await userRow(u.id)).vipProUntil).getTime(), end1 + 30 * DAY);
  // ON_HOLD (5): payment failed after the period -> perks stop now
  play.setSub(t, { state: 'SUBSCRIPTION_STATE_ON_HOLD', expiry: Date.now() - 1000, autoRenew: true });
  await rtdn({ subscriptionNotification: { version: '1.0', notificationType: 5, purchaseToken: t, subscriptionId: plan.productId } });
  row = await prisma.vipSubscription.findFirst({ where: { userId: u.id } });
  assert.equal(row.status, 'SUSPENDED');
  assert.equal((await api('/api/vip/status', { token, headers: APP })).body.vip.active, false);
  // RECOVERED (1)
  play.setSub(t, { state: 'SUBSCRIPTION_STATE_ACTIVE', expiry: Date.now() + 30 * DAY });
  await rtdn({ subscriptionNotification: { version: '1.0', notificationType: 1, purchaseToken: t, subscriptionId: plan.productId } });
  assert.equal((await prisma.vipSubscription.findFirst({ where: { userId: u.id } })).status, 'ACTIVE');
  assert.equal((await api('/api/vip/status', { token, headers: APP })).body.vip.active, true);
  // EXPIRED (13)
  play.setSub(t, { state: 'SUBSCRIPTION_STATE_EXPIRED', expiry: Date.now() - 1000 });
  await rtdn({ subscriptionNotification: { version: '1.0', notificationType: 13, purchaseToken: t, subscriptionId: plan.productId } });
  assert.equal((await prisma.vipSubscription.findFirst({ where: { userId: u.id } })).status, 'EXPIRED');
  assert.equal((await api('/api/vip/status', { token, headers: APP })).body.vip.active, false);
  const titles = (await prisma.notification.findMany({ where: { userId: u.id } })).map((n) => n.title).join(' | ');
  assert.match(titles, /تم تجديد VIP/); assert.match(titles, /معلّق/);
});

test('B7. RTDN authentication: no / wrong secret refused; Google OIDC JWT accepted only with the right audience; duplicates ignored', async () => {
  const body = pushBody({ packageName: env.GOOGLE_PLAY_PACKAGE_NAME, testNotification: { version: '1.0' } }, `test-${uid()}`);
  assert.equal((await api('/api/billing/google-play/rtdn', { method: 'POST', body })).status, 401);
  assert.equal((await api('/api/billing/google-play/rtdn?token=wrong', { method: 'POST', body })).status, 401);
  const ok = await api(`/api/billing/google-play/rtdn?token=${RTDN_TOKEN}`, { method: 'POST', body });
  assert.equal(ok.status, 200); assert.equal(ok.body.status, 'IGNORED');
  const dup = await api(`/api/billing/google-play/rtdn?token=${RTDN_TOKEN}`, { method: 'POST', body });
  assert.equal(dup.body.duplicate, true);
  assert.equal(await prisma.paymentEvent.count({ where: { provider: 'google_play', eventId: body.message.messageId } }), 1);
  // another app's notification is refused
  const other = await api(`/api/billing/google-play/rtdn?token=${RTDN_TOKEN}`, { method: 'POST', body: pushBody({ packageName: 'com.someone.else', testNotification: {} }) });
  assert.equal(other.body.status, 'REJECTED');

  // OIDC: a token signed by "Google" (a local test key published through the injected JWKS provider)
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'test-kid', alg: 'RS256', use: 'sig' };
  gp.setKeysProvider(async () => [jwk]);
  Object.assign(env, { GOOGLE_PLAY_RTDN_AUDIENCE: 'https://api.tikboz.test/rtdn', GOOGLE_PLAY_RTDN_SERVICE_ACCOUNT: 'pubsub-push@tikboz.iam.gserviceaccount.com' });
  const sign = (claims) => {
    const b = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');
    const unsigned = `${b({ alg: 'RS256', kid: 'test-kid', typ: 'JWT' })}.${b(claims)}`;
    return `${unsigned}.${crypto.sign('RSA-SHA256', Buffer.from(unsigned), privateKey).toString('base64url')}`;
  };
  const now = Math.floor(Date.now() / 1000);
  const good = { iss: 'https://accounts.google.com', aud: 'https://api.tikboz.test/rtdn', email: 'pubsub-push@tikboz.iam.gserviceaccount.com', email_verified: true, iat: now, exp: now + 600 };
  try {
    const okJwt = await api('/api/billing/google-play/rtdn', { method: 'POST', body: pushBody({ packageName: env.GOOGLE_PLAY_PACKAGE_NAME, testNotification: {} }), headers: { authorization: `Bearer ${sign(good)}` } });
    assert.equal(okJwt.status, 200, JSON.stringify(okJwt.body));
    for (const bad of [{ ...good, aud: 'https://evil.test' }, { ...good, exp: now - 3600 }, { ...good, email: 'someone@evil.test' }, { ...good, iss: 'https://evil.test' }]) {
      const r = await api('/api/billing/google-play/rtdn', { method: 'POST', body: pushBody({ packageName: env.GOOGLE_PLAY_PACKAGE_NAME, testNotification: {} }), headers: { authorization: `Bearer ${sign(bad)}` } });
      assert.equal(r.status, 401, JSON.stringify(bad));
    }
    const { privateKey: otherKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    const b = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');
    const unsigned = `${b({ alg: 'RS256', kid: 'test-kid' })}.${b(good)}`;
    const forged = `${unsigned}.${crypto.sign('RSA-SHA256', Buffer.from(unsigned), otherKey).toString('base64url')}`;
    assert.equal((await api('/api/billing/google-play/rtdn', { method: 'POST', body: pushBody({ testNotification: {} }), headers: { authorization: `Bearer ${forged}` } })).status, 401, 'signature checked');
  } finally {
    gp.setKeysProvider(null);
    Object.assign(env, { GOOGLE_PLAY_RTDN_AUDIENCE: '', GOOGLE_PLAY_RTDN_SERVICE_ACCOUNT: '' });
  }
});

test('B8. refunds: a voided points purchase takes the points back once (never below 0); a voided subscription revokes VIP; a forged voided message is refused', async () => {
  const u = await makeUser(); const token = await login(u);
  const pkg = await makePackage(1000n, 0n);
  const t = play.buyProduct(pkg.slug, u.id);
  await api('/api/billing/google-play/verify', { method: 'POST', token, headers: APP, body: { productId: pkg.slug, purchaseToken: t } });
  assert.equal(await points(u.id), 1000n);
  // forged: Google's voided list does not contain it
  const forged = await rtdn({ voidedPurchaseNotification: { purchaseToken: t, orderId: 'x', productType: 2, refundType: 1 } });
  assert.equal(forged.body.status, 'REJECTED'); assert.equal(await points(u.id), 1000n);
  // the user spends 400, then Google refunds: 600 are taken back, 400 recorded as shortfall
  await require('../src/services/points.service').adjustPoints(u.id, -400n, 'CAMPAIGN_SPEND', { kind: 'CAMPAIGN_SPEND', note: 'test spend' });
  play.void(t, 2);
  const msg = `void-${uid()}`;
  const r = await rtdn({ voidedPurchaseNotification: { purchaseToken: t, orderId: 'x', productType: 2, refundType: 1 } }, msg);
  assert.equal(r.body.status, 'PROCESSED', JSON.stringify(r.body));
  assert.equal(await points(u.id), 0n);
  const p = await prisma.purchase.findFirst({ where: { userId: u.id } });
  assert.equal(p.status, 'REFUNDED'); assert.equal(p.refundShortfall, 400n);
  await rtdn({ voidedPurchaseNotification: { purchaseToken: t, orderId: 'x', productType: 2, refundType: 1 } }, msg);
  await rtdn({ voidedPurchaseNotification: { purchaseToken: t, orderId: 'x', productType: 2, refundType: 1 } });
  assert.equal(await prisma.pointLog.count({ where: { userId: u.id, refType: 'Purchase', refId: p.id, delta: { lt: 0n } } }), 1, 'refunded once');

  const plan = await vipPlan();
  const ts = play.subscribe(plan.productId, u.id);
  await api('/api/billing/google-play/verify', { method: 'POST', token, headers: APP, body: { type: 'subs', planKey: plan.key, productId: plan.productId, purchaseToken: ts } });
  assert.equal((await api('/api/vip/status', { token, headers: APP })).body.vip.active, true);
  play.void(ts, 1);
  const rv = await rtdn({ voidedPurchaseNotification: { purchaseToken: ts, orderId: 'y', productType: 1, refundType: 1 } });
  assert.equal(rv.body.status, 'PROCESSED');
  const row = await prisma.vipSubscription.findFirst({ where: { userId: u.id, source: 'PLAY' } });
  assert.equal(row.status, 'CANCELLED'); assert.ok(row.revokedAt);
  assert.equal((await api('/api/vip/status', { token, headers: APP })).body.vip.active, false);
  // a revoked subscription is never re-activated by a later sync
  play.setSub(ts, { state: 'SUBSCRIPTION_STATE_ACTIVE', expiry: Date.now() + 10 * DAY });
  await rtdn({ subscriptionNotification: { version: '1.0', notificationType: 2, purchaseToken: ts, subscriptionId: plan.productId } });
  assert.equal((await prisma.vipSubscription.findFirst({ where: { id: row.id } })).status, 'CANCELLED');
});

test('B9. VIP days won on a wheel during a Play subscription are kept after renewals and start at once after a refund', async () => {
  const u = await makeUser(); const token = await login(u);
  const plan = await vipPlan();
  const t = play.subscribe(plan.productId, u.id, { days: 30 });
  await api('/api/billing/google-play/verify', { method: 'POST', token, headers: APP, body: { type: 'subs', planKey: plan.key, productId: plan.productId, purchaseToken: t } });
  const end1 = new Date(play.sub(t).lineItems[0].expiryTime).getTime();
  // 7 days won on the lucky wheel (delivered by the real reward code)
  const R = require('../src/services/wheelRewards.service');
  const settings = await require('../src/services/appSettings.service').getSettings();
  await prisma.$transaction((tx) => R.deliverInTx(tx, { wheel: 'MAIN', userId: u.id, prize: { label: 'VIP 7', type: 'VIP_DAYS', vipDays: 7, existingVipPolicy: 'ADD_TO_END' }, settings, source: 'ADMIN', reason: 'test' }));
  const won = await prisma.vipSubscription.findFirst({ where: { userId: u.id, source: 'LUCKY_WHEEL' } });
  assert.ok(won, 'the wheel VIP row says where it came from');
  assert.equal(new Date((await userRow(u.id)).vipProUntil).getTime(), end1 + 7 * DAY);
  // renewal: Google's new end + the 7 won days (the reward is not swallowed by the renewal)
  play.setSub(t, { expiry: end1 + 30 * DAY });
  await rtdn({ subscriptionNotification: { version: '1.0', notificationType: 2, purchaseToken: t, subscriptionId: plan.productId } });
  assert.equal(new Date((await userRow(u.id)).vipProUntil).getTime(), end1 + 37 * DAY);
  // refund of the subscription: the 7 won days start now
  play.void(t, 1);
  const before = Date.now();
  await rtdn({ voidedPurchaseNotification: { purchaseToken: t, orderId: 'z', productType: 1, refundType: 1 } });
  const until = new Date((await userRow(u.id)).vipProUntil).getTime();
  assert.ok(until >= before + 7 * DAY - 5000 && until <= Date.now() + 7 * DAY + 5000, `about now + 7 days (${new Date(until).toISOString()})`);
  const st = (await api('/api/vip/status', { token, headers: APP })).body.vip;
  assert.equal(st.active, true); assert.equal(st.source, 'LUCKY_WHEEL'); assert.equal(st.paid, false);
  assert.equal(st.canPurchase, false, 'a user with a free VIP is not asked to pay');
});

test('B10. upgrade / re-subscribe (linkedPurchaseToken): the replaced subscription ends, the new one rules', async () => {
  const u = await makeUser(); const token = await login(u);
  const plan = await vipPlan();
  const t1 = play.subscribe(plan.productId, u.id, { days: 30 });
  await api('/api/billing/google-play/verify', { method: 'POST', token, headers: APP, body: { type: 'subs', planKey: plan.key, productId: plan.productId, purchaseToken: t1 } });
  const t2 = play.subscribe(plan.productId, u.id, { days: 90, linkedPurchaseToken: t1 });
  const r = await api('/api/billing/google-play/verify', { method: 'POST', token, headers: APP, body: { type: 'subs', planKey: plan.key, productId: plan.productId, purchaseToken: t2 } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const rows = await prisma.vipSubscription.findMany({ where: { userId: u.id }, orderBy: { createdAt: 'asc' } });
  assert.equal(rows[0].status, 'CANCELLED'); assert.equal(rows[0].storeState, 'REPLACED');
  assert.equal(rows[1].status, 'ACTIVE'); assert.equal(rows[1].linkedTokenHash, gp.tokenHash(t1));
  assert.equal(new Date((await userRow(u.id)).vipProUntil).getTime(), new Date(play.sub(t2).lineItems[0].expiryTime).getTime());
});

test('B11. the other payment methods are gone: 410 everywhere, settings say Google Play only, admin cannot re-enable them', async () => {
  const u = await makeUser(); const token = await login(u);
  const pkg = await makePackage();
  const offer = await prisma.offer.create({ data: { title: 'عرض', newPriceCents: 99, packageId: pkg.id } });
  for (const [p, body] of [
    ['/api/packages/buy', { packageId: pkg.id, method: 'baridimob', transactionId: 'T1', receiptImageData: 'data:image/png;base64,AA' }],
    ['/api/packages/paypal/create-order', { packageId: pkg.id }],
    ['/api/packages/paypal/capture', { orderId: 'X' }],
    ['/api/vip/subscribe', { planKey: 'vip_monthly', method: 'binance_pay', transactionId: 'T2' }],
    [`/api/offers/${offer.id}/buy`, { method: 'usdt_trc20', transactionId: 'T3' }],
    ['/api/payments/paypal/webhook', { id: 'WH', event_type: 'PAYMENT.CAPTURE.COMPLETED' }],
  ]) {
    const r = await api(p, { method: 'POST', token, headers: { ...APP, 'X-TIKBOZ-Channel': 'direct' }, body });
    assert.equal(r.status, 410, `${p}: ${JSON.stringify(r.body)}`); assert.equal(r.body.code, 'PAYMENT_METHOD_REMOVED');
  }
  assert.equal(await prisma.purchase.count({ where: { userId: u.id } }), 0);
  const cfg = await api('/api/config/client', { headers: APP });
  assert.deepEqual(cfg.body.config.payments.methods.map((m) => m.key), ['google_play']);
  assert.equal(cfg.body.config.payments.playBillingOnly, true);
  const put = await api('/api/admin/payments/methods', { method: 'PUT', token: adminToken, body: { methods: [{ key: 'paypal', label: 'PayPal', enabled: true }] } });
  assert.equal(put.status, 410);
  const legacyPut = await api('/api/admin/settings/payments', { method: 'PUT', token: adminToken, body: { payments: { playBillingOnly: false, methods: [{ key: 'baridimob', label: 'BaridiMob', enabled: true }] } } });
  assert.equal(legacyPut.status, 200);
  assert.deepEqual(legacyPut.body.payments.methods.map((m) => m.key), ['google_play'], 'stored manual methods are ignored');
  const info = await api('/api/admin/payments/methods', { token: adminToken });
  assert.equal(info.body.providers.google_play.configured, true, '(fake Play API installed for this test)');
  assert.equal(info.body.providers.paypal, undefined);
});

test('B12. VIP auto-expiry: when the paid period passes, perks stop by themselves and the user is told once', async () => {
  const u = await makeUser(); const token = await login(u);
  const plan = await vipPlan();
  const t = play.subscribe(plan.productId, u.id, { days: 30 });
  await api('/api/billing/google-play/verify', { method: 'POST', token, headers: APP, body: { type: 'subs', planKey: plan.key, productId: plan.productId, purchaseToken: t } });
  // 31 days later (no notification from Google arrived): vipProUntil alone stops the perks
  const later = new Date(Date.now() + 31 * DAY);
  const usr = await userRow(u.id);
  assert.equal(vip.isActive(usr, later), false);
  const st = await vip.statusFor(usr, null, later);
  assert.equal(st.active, false); assert.equal(st.canPurchase, true);
  const n = await vip.sweepExpired(later);
  assert.ok(n >= 1);
  assert.equal((await prisma.vipSubscription.findFirst({ where: { userId: u.id } })).status, 'EXPIRED');
  assert.equal(await prisma.notification.count({ where: { userId: u.id, title: { contains: 'انتهى اشتراك VIP' } } }), 1);
  await vip.sweepExpired(later);
  assert.equal(await prisma.notification.count({ where: { userId: u.id, title: { contains: 'انتهى اشتراك VIP' } } }), 1, 'told once');
});
