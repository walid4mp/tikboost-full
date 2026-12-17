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
const billing = require('../src/controllers/billing.controller');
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
  await vip.grant({ userId: u.id, planKey: 'vip_pro_monthly', days: 30, kind: 'ADMIN_GRANT', actor: admin });
  const st = await vip.statusFor(fresh(u.id));
  assert.equal(st.active, true); assert.equal(st.planKey, 'vip_pro_monthly'); assert.ok(st.badge && st.badge.icon);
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

test('VIP 5. v1.9: an old manual VIP request can no longer be approved (Google Play only); it can be rejected once', async () => {
  const admin = await user({ role: 'SUPER_ADMIN' });
  const u = await user();
  const req1 = await T.fake.vipSubscription.create({ data: { userId: u.id, status: 'PENDING', planKey: 'vip_monthly', priceCents: 499 } });
  const a = await call(vipCtrl.actionAdmin, { user: admin, params: { id: req1.id }, body: { decision: 'APPROVED' } });
  assert.equal(a.status, 410, JSON.stringify(a.body));
  assert.equal(a.body.code, 'PAYMENT_METHOD_REMOVED');
  assert.equal(fresh(u.id).vipProUntil || null, null);
  const c = await call(vipCtrl.actionAdmin, { user: admin, params: { id: req1.id }, body: { decision: 'REJECTED' } });
  assert.equal(c.status, 200, JSON.stringify(c.body));
  const d = await call(vipCtrl.actionAdmin, { user: admin, params: { id: req1.id }, body: { decision: 'REJECTED' } });
  assert.equal(d.status, 409);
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
  return T.fake.purchase.create({ data: { userId: u.id, packageId: pkg.id, pointsGiven: 1000n, priceCents: 499, currency: 'USD', method: 'google_play', status: 'PENDING', ...over } });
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

test('PAY 1b. v1.9: an old manual / PayPal request cannot be approved any more (no points), only rejected', async () => {
  const admin = await user({ role: 'SUPER_ADMIN' });
  const u = await user();
  for (const method of ['manual_transfer', 'paypal', 'baridimob', 'binance_pay']) {
    const p = await pendingPurchase(u, { method });
    await assert.rejects(() => payments.approve(p.id, { actor: admin }), (e) => e.code === 'PAYMENT_METHOD_REMOVED');
    await payments.close(p.id, 'REJECTED', { actor: admin, reason: 'method removed' });
  }
  assert.equal(fresh(u.id).points, 0n);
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

test('PAY 3. v1.8: the removed payment methods answer 410 and record nothing (manual, PayPal order/capture/webhook, VIP manual, offers)', async () => {
  const u = await user();
  const before = { purchases: rows('purchase').length, vip: rows('vipSubscription').length, events: rows('paymentEvent').length };
  for (const body of [{ packageId: 'x', method: 'baridimob', transactionId: 'T1' }, { method: 'paypal' }, { planKey: 'vip_monthly', method: 'binance_pay' }]) {
    const r = await call(billing.removed, { user: u, body });
    assert.equal(r.status, 410); assert.equal(r.body.code, 'PAYMENT_METHOD_REMOVED');
  }
  assert.deepEqual({ purchases: rows('purchase').length, vip: rows('vipSubscription').length, events: rows('paymentEvent').length }, before);
});

test('PAY 4. v1.8: Google Play is the only payment method, whatever was stored before', async () => {
  const { getSettings } = require('../src/services/appSettings.service');
  await updateSettings({ payments: { playBillingOnly: false, methods: [{ key: 'baridimob', label: 'BaridiMob', enabled: true }, { key: 'paypal', label: 'PayPal', enabled: true }] } });
  const s = await getSettings();
  assert.equal(s.payments.playBillingOnly, true);
  assert.deepEqual(s.payments.methods.map((m) => m.key), ['google_play']);
  const st = await call(vipCtrl.status, { user: await user(), method: 'GET' });
  assert.equal(st.body.vipPro.manualPaymentAllowed, false);
  assert.equal(typeof vipCtrl.subscribe, 'undefined', 'the manual VIP request handler is gone');
});
