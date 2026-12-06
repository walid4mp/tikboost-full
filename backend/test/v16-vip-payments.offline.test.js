/**
 * TIKBOZ v1.6 — VIP (grant, extend, period, suspend/resume, cancel, expiry, badge, rewards, approvals) and
 * payments (no points before confirmation, approve once, reject only pending, refund, webhook dedupe/signature).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const T = require('./helpers/offline');
const { call } = require('./helpers/http');
const vip = require('../src/services/vip.service');
const vipCtrl = require('../src/controllers/vip.controller');
const payments = require('../src/services/payments.service');
const paypalCtrl = require('../src/controllers/paypal.controller');
const { updateSettings } = require('../src/services/appSettings.service');

const rows = (m) => T.fake._state()[m];
const DAY = 86400000;
let seq = 0;
async function user(over = {}) {
  seq += 1;
  return T.fake.user.create({ data: { email: `v${seq}-${Date.now()}@example.com`, name: `V ${seq}`, password: 'x', referralCode: `V${seq}X${Date.now()}`, deviceId: `vd${seq}-${Date.now()}`.padEnd(40, 'x'), emailVerified: true, ...over } });
}
const fresh = (id) => rows('user').find((u) => u.id === id);

test.beforeEach(() => T.reset());

test('VIP 1. free grant by admin: active, badge, plan, history row, audit', async () => {
  const admin = await user({ role: 'SUPER_ADMIN' });
  const u = await user();
  await vip.grant({ userId: u.id, planKey: 'vip_pro', days: 30, kind: 'ADMIN_GRANT', actor: admin });
  const st = await vip.statusFor(fresh(u.id));
  assert.equal(st.active, true); assert.equal(st.planKey, 'vip_pro'); assert.ok(st.badge && st.badge.icon);
  assert.ok(st.daysLeft >= 29 && st.daysLeft <= 30);
  assert.equal(rows('vipSubscription').filter((s) => s.userId === u.id && s.status === 'ACTIVE').length, 1);
  assert.equal(rows('adminLog').filter((l) => l.action === 'VIP_ADMIN_GRANT').length, 1);
});

test('VIP 2. extend adds to the current end (never shortens); explicit period sets start/end', async () => {
  const admin = await user({ role: 'SUPER_ADMIN' });
  const u = await user();
  await vip.grant({ userId: u.id, days: 10, kind: 'ADMIN_GRANT', actor: admin });
  const end1 = new Date(fresh(u.id).vipProUntil).getTime();
  await vip.grant({ userId: u.id, days: 5, kind: 'EXTENSION', actor: admin });
  assert.equal(new Date(fresh(u.id).vipProUntil).getTime(), end1 + 5 * DAY);
  const endAt = new Date(Date.now() + 90 * DAY).toISOString();
  await vip.grant({ userId: u.id, endAt, kind: 'ADMIN_GRANT', actor: admin });
  assert.equal(new Date(fresh(u.id).vipProUntil).toISOString(), endAt);
  await assert.rejects(() => vip.grant({ userId: u.id, endAt: new Date(Date.now() - DAY).toISOString(), actor: admin }), (e) => e.code === 'VIP_END_IN_PAST');
});

test('VIP 3. suspend stops perks now and keeps the remaining time; resume gives it back; cancel ends it', async () => {
  const admin = await user({ role: 'SUPER_ADMIN' });
  const u = await user();
  await vip.grant({ userId: u.id, days: 20, kind: 'ADMIN_GRANT', actor: admin });
  await vip.suspend({ userId: u.id, reason: 'abuse check', actor: admin });
  assert.equal((await vip.statusFor(fresh(u.id))).active, false, 'badge and perks gone while suspended');
  await vip.resume({ userId: u.id, actor: admin });
  const left = (new Date(fresh(u.id).vipProUntil).getTime() - Date.now()) / DAY;
  assert.ok(left > 19.9 && left <= 20.01, `remaining ${left}`);
  await vip.cancel({ userId: u.id, reason: 'refund', actor: admin });
  assert.equal((await vip.statusFor(fresh(u.id))).active, false);
  assert.equal(fresh(u.id).vipPlanKey, null);
});

test('VIP 4. expiry: once vipProUntil passes the user is a regular user everywhere (status, perks)', async () => {
  const u = await user({ vipProUntil: new Date(Date.now() - 1000), vipPlanKey: 'vip_monthly' });
  const st = await vip.statusFor(u);
  assert.equal(st.active, false); assert.equal(st.badge, null);
  await T.fake.vipSubscription.create({ data: { userId: u.id, status: 'ACTIVE', expiresAt: new Date(Date.now() - 1000) } });
  assert.equal(await vip.sweepExpired(), 1);
});

test('VIP 5. paid request approved once: a second approval click cannot extend twice; reject only PENDING', async () => {
  const admin = await user({ role: 'SUPER_ADMIN' });
  const u = await user();
  const req1 = await T.fake.vipSubscription.create({ data: { userId: u.id, status: 'PENDING', planKey: 'vip_monthly', priceCents: 499 } });
  const a = await call(vipCtrl.actionAdmin, { user: admin, params: { id: req1.id }, body: { decision: 'APPROVED' } });
  assert.equal(a.status, 200, JSON.stringify(a.body));
  const end = fresh(u.id).vipProUntil;
  const b = await call(vipCtrl.actionAdmin, { user: admin, params: { id: req1.id }, body: { decision: 'APPROVED' } });
  assert.equal(b.status, 409);
  assert.equal(fresh(u.id).vipProUntil.getTime(), end.getTime());
  const c = await call(vipCtrl.actionAdmin, { user: admin, params: { id: req1.id }, body: { decision: 'REJECTED' } });
  assert.equal(c.status, 409, 'an active subscription is not "rejected"');
});

test('VIP 6. daily reward: VIP only, once per day, configurable (no fixed value in the app)', async () => {
  const u = await user({ vipProUntil: new Date(Date.now() + DAY) });
  await assert.rejects(() => vip.claimReward(u, 'DAILY'), (e) => e.code === 'VIP_REWARD_DISABLED');
  await updateSettings({ vipPro: { rewards: { dailyPoints: 25 } } });
  const r = await vip.claimReward(u, 'DAILY');
  assert.equal(r.points, 25);
  await assert.rejects(() => vip.claimReward(fresh(u.id), 'DAILY'), (e) => e.code === 'VIP_REWARD_ALREADY_CLAIMED');
  assert.equal(fresh(u.id).points, 25n);
  const regular = await user();
  await assert.rejects(() => vip.claimReward(regular, 'DAILY'), (e) => e.code === 'VIP_REQUIRED');
});

/* ------------------------------------------------------------------ payments */

async function pendingPurchase(u, over = {}) {
  const pkg = await T.fake.pointPackage.create({ data: { name: 'P', slug: `p-${Math.random()}`, priceCents: 499, points: 1000n, bonusPoints: 0n } });
  return T.fake.purchase.create({ data: { userId: u.id, packageId: pkg.id, pointsGiven: 1000n, priceCents: 499, currency: 'USD', method: 'paypal', status: 'PENDING', ...over } });
}

test('PAY 1. no points while PENDING or FAILED; approval credits once even on a double click', async () => {
  const admin = await user({ role: 'SUPER_ADMIN' });
  const u = await user();
  const p = await pendingPurchase(u);
  assert.equal(fresh(u.id).points, 0n);
  const [r1, r2] = await Promise.all([payments.approve(p.id, { actor: admin }), payments.approve(p.id, { actor: admin })]);
  assert.equal([r1.credited, r2.credited].filter(Boolean).length, 1);
  assert.equal(fresh(u.id).points, 1000n);
  const failed = await pendingPurchase(u);
  await payments.close(failed.id, 'FAILED', { reason: 'card declined' });
  await assert.rejects(() => payments.approve(failed.id, { actor: admin }), (e) => e.code === 'PURCHASE_STATE');
  assert.equal(fresh(u.id).points, 1000n);
});

test('PAY 2. refund takes the points back; if already spent, the balance stops at 0 and the shortfall is recorded', async () => {
  const admin = await user({ role: 'SUPER_ADMIN' });
  const u = await user();
  const p = await pendingPurchase(u);
  await payments.approve(p.id, { actor: admin });
  await require('../src/services/points.service').adjustPoints(u.id, -700n, 'CAMPAIGN_SPEND');
  const r = await payments.refund(p.id, { actor: admin, reason: 'chargeback' });
  assert.equal(r.reversed, '300'); assert.equal(r.shortfall, '700');
  assert.equal(fresh(u.id).points, 0n);
  const again = await payments.refund(p.id, { actor: admin });
  assert.equal(again.alreadyProcessed, true);
});

test('PAY 3. PayPal webhook: bad signature -> rejected, no points; valid -> credited; duplicate event -> not re-processed; wrong amount -> rejected', async () => {
  const env = require('../src/config/env');
  Object.assign(env, { PAYPAL_CLIENT_ID: 'cid', PAYPAL_CLIENT_SECRET: 'sec', PAYPAL_WEBHOOK_ID: 'WH-1' });
  const u = await user();
  const p = await pendingPurchase(u);
  const realFetch = global.fetch;
  let verdict = 'FAILURE';
  global.fetch = async (url) => {
    if (String(url).includes('/oauth2/token')) return { ok: true, status: 200, json: async () => ({ access_token: 't' }) };
    return { ok: true, status: 200, json: async () => ({ verification_status: verdict }) };
  };
  try {
    const ev = (id, value = '4.99') => ({ id, event_type: 'PAYMENT.CAPTURE.COMPLETED', resource: { id: `CAP-${id}`, custom_id: p.id, amount: { currency_code: 'USD', value } } });
    const bad = await call(paypalCtrl.webhook, { body: ev('E1') });
    assert.equal(bad.status, 400); assert.equal(fresh(u.id).points, 0n);
    verdict = 'SUCCESS';
    const wrong = await call(paypalCtrl.webhook, { body: ev('E2', '0.01') });
    assert.equal(wrong.body.status, 'REJECTED'); assert.equal(fresh(u.id).points, 0n);
    const ok = await call(paypalCtrl.webhook, { body: ev('E3') });
    assert.equal(ok.body.status, 'PROCESSED'); assert.equal(fresh(u.id).points, 1000n);
    const dup = await call(paypalCtrl.webhook, { body: ev('E3') });
    assert.equal(dup.body.duplicate, true);
    const otherEventSamePayment = await call(paypalCtrl.webhook, { body: ev('E4') });
    assert.equal(otherEventSamePayment.status, 200);
    assert.equal(fresh(u.id).points, 1000n, 'never credited twice');
    assert.deepEqual(rows('paymentEvent').map((e) => e.status).sort(), ['PROCESSED', 'PROCESSED', 'REJECTED', 'REJECTED']);
  } finally { global.fetch = realFetch; }
});

test('PAY 4. "Play billing only" blocks manual and PayPal orders for digital goods', async () => {
  await updateSettings({ payments: { playBillingOnly: true } });
  const u = await user();
  const pkgCtrl = require('../src/controllers/package.controller');
  const r = await call(pkgCtrl.purchase, { user: u, body: { packageId: 'x', method: 'baridimob' } });
  assert.equal(r.status, 403); assert.equal(r.body.code, 'PLAY_BILLING_ONLY');
  const v = await call(vipCtrl.subscribe, { user: u, body: { planKey: 'vip_monthly' } });
  assert.equal(v.status, 403);
});
