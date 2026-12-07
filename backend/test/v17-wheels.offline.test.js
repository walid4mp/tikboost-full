/**
 * TIKBOZ v1.7 — wheels (offline, in-memory Prisma). The same scenarios run against a real PostgreSQL in
 * v17-wheels.postgres.integration.test.js. Odds are set by the admin API (100 % on one prize) so a test can
 * know the outcome without touching the random generator.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const T = require('./helpers/offline');
const { call } = require('./helpers/http');
const E = require('../src/services/wheelEngine');
const R = require('../src/services/wheelRewards.service');
const lucky = require('../src/services/luckyWheel.service');
const rw = require('../src/services/referralWheel.service');
const vip = require('../src/services/vip.service');
const adminV17 = require('../src/controllers/wheelAdminV17.controller');
const vipCtrl = require('../src/controllers/vip.controller');
const packageCtrl = require('../src/controllers/package.controller');
const { updateSettings } = require('../src/services/appSettings.service');

const rows = (m) => T.fake._state()[m];
const fresh = (id) => rows('user').find((u) => u.id === id);
const DAY = 86400000;
const V2 = new Set(['wheel-v2']);
let seq = 0;
const rid = () => `req-${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 8)}`;
async function user(over = {}) {
  seq += 1;
  return T.fake.user.create({ data: { email: `w${seq}-${Date.now()}@example.com`, name: `Wheel ${seq}`, password: 'x', referralCode: `WH${seq}X${Date.now()}`, deviceId: `wd${seq}-${Date.now()}`.padEnd(40, 'x'), emailVerified: true, ...over } });
}
async function admin() { return user({ role: 'SUPER_ADMIN' }); }
async function luckyPrize(data) { return T.fake.wheelPrize.create({ data: { color: '#123456', isActive: true, ...data } }); }
async function refPrize(data) { return T.fake.referralWheelPrize.create({ data: { color: '#123456', isActive: true, ...data } }); }
async function onlyLucky(data) { await T.fake.wheelPrize.deleteMany({}); return luckyPrize({ weight: 10000, ...data }); }
async function enableLucky(over = {}) { await lucky.saveConfig({ enabled: true, dailySpinsLimit: 1, periodHours: 24, ...over }); }
async function enableReferral(participation) { rw._resetCacheForTests(); return rw.saveConfig({ enabled: true, scheduleType: 'ALWAYS', participation }); }
async function qualifiedReferrals(owner, n) {
  for (let i = 0; i < n; i += 1) {
    const f = await user({ referredById: owner.id }); // eslint-disable-line no-await-in-loop
    await T.fake.referralInvite.create({ data: { referrerId: owner.id, refereeId: f.id, status: 'QUALIFIED', qualifiedAt: new Date() } }); // eslint-disable-line no-await-in-loop
  }
}

test.beforeEach(() => T.reset());

/* ------------------------------------------------------------------ engine */

test('engine: odds must total exactly 100 % over the active prizes', () => {
  assert.throws(() => E.validateOdds([{ id: 'a', chancePct: 40 }, { id: 'b', chancePct: 59.99 }], ['a', 'b']), /100%/);
  assert.throws(() => E.validateOdds([{ id: 'a', chancePct: 100.5 }], ['a']), /بين 0 و100/);
  assert.throws(() => E.validateOdds([{ id: 'a', chancePct: 33.333 }, { id: 'b', chancePct: 66.667 }], ['a', 'b']), /برقمين/);
  assert.throws(() => E.validateOdds([{ id: 'a', chancePct: 100 }], ['a', 'b']), /لكل جائزة/);
  const m = E.validateOdds([{ id: 'a', chancePct: 40 }, { id: 'b', chancePct: 25 }, { id: 'c', chancePct: 35 }], ['a', 'b', 'c']);
  assert.deepEqual([...m.values()], [4000, 2500, 3500]);
});

test('engine: referral levels — 3 => 1 repeating, and 10 => 3 + 20 => 5', () => {
  const r3 = E.normalizeParticipation({ levels: [{ referrals: 3, spins: 1 }], repeat: true });
  const a = E.referralConversions(r3, 10, null);
  assert.equal(a.grants.length, 3); assert.equal(a.remaining, 1); assert.equal(a.next.increment, 3);
  const r = E.normalizeParticipation({ levels: [{ referrals: 20, spins: 5 }, { referrals: 10, spins: 3 }], repeat: false });
  assert.deepEqual(r.levels, [{ referrals: 10, spins: 3 }, { referrals: 20, spins: 5 }]);
  const b = E.referralConversions(r, 25, null);
  assert.deepEqual(b.grants.map((g) => g.spins), [3, 5]);
  assert.equal(b.next, null, 'no repeat: rules exhausted after the last level');
  assert.throws(() => E.normalizeParticipation({ levels: [{ referrals: 0, spins: 1 }] }), /1 أو أكثر/);
});

test('engine: a prize outside its dates, out of stock, over its winners or for another audience cannot be won', () => {
  const now = Date.now();
  const base = { isActive: true, weight: 100 };
  const ctx = { nowMs: now, isVip: false, userId: 'u1', userWins: 0, userIsWinner: false };
  assert.equal(E.prizeUnavailableReason({ ...base, startsAt: new Date(now + DAY) }, ctx), 'NOT_STARTED');
  assert.equal(E.prizeUnavailableReason({ ...base, endsAt: new Date(now - 1) }, ctx), 'ENDED');
  assert.equal(E.prizeUnavailableReason({ ...base, stockTotal: 2, stockUsed: 2 }, ctx), 'OUT_OF_STOCK');
  assert.equal(E.prizeUnavailableReason({ ...base, maxWinners: 1, winnersCount: 1 }, ctx), 'MAX_WINNERS');
  assert.equal(E.prizeUnavailableReason({ ...base, maxWinsPerUser: 1 }, { ...ctx, userWins: 1 }), 'USER_LIMIT');
  assert.equal(E.prizeUnavailableReason({ ...base, audience: 'VIP' }, ctx), 'AUDIENCE');
  assert.equal(E.prizeUnavailableReason({ ...base, audience: 'SELECTED', targetUserIds: ['u1'] }, ctx), null);
  assert.equal(E.prizeUnavailableReason({ ...base, deletedAt: new Date() }, ctx), 'INACTIVE');
});

/* ------------------------------------------------------------------ lucky wheel */

test('tests 1, 3, 4, 5, 10: lucky wheel loads prizes from the server, a spin pays points once, a retry replays', async () => {
  await enableLucky();
  await onlyLucky({ label: '50 نقطة', type: 'POINTS', points: 50n });
  const u = await user();
  const segs = await lucky.prizesFor(u.id);
  assert.equal(segs.length, 1); assert.equal(segs[0].type, 'POINTS');
  const id = rid();
  const a = await lucky.spin(u.id, { requestId: id, features: V2 });
  assert.equal(a.points, '50'); assert.equal(a.reward.type, 'POINTS'); assert.equal(a.reward.status, 'DELIVERED');
  const b = await lucky.spin(u.id, { requestId: id, features: V2 });
  assert.equal(b.replayed, true); assert.equal(b.reward.operationId, a.reward.operationId);
  assert.equal(fresh(u.id).points, 50n, 'paid exactly once');
  assert.equal(rows('pointLog').filter((l) => l.userId === u.id).length, 1);
  assert.equal(rows('wheelReward').length, 1);
  assert.equal(rows('spinLog')[0].rewardId, rows('wheelReward')[0].id);
});

test('test 11: no spin without a play or a participation; an admin participation allows one more', async () => {
  await enableLucky({ dailySpinsLimit: 1 });
  await onlyLucky({ label: '5', type: 'POINTS', points: 5n });
  const u = await user();
  await lucky.spin(u.id, { requestId: rid(), features: V2 });
  await assert.rejects(lucky.spin(u.id, { requestId: rid(), features: V2 }), (e) => e.code === 'DAILY_SPIN_LIMIT');
  const ad = await admin();
  const g = await call(adminV17.userGrant, { user: ad, params: { id: u.id }, body: { kind: 'SPINS', wheel: 'LUCKY', quantity: 1, reason: 'تعويض عطل', idempotencyKey: 'grant-spin-0001' } });
  assert.equal(g.status, 201, JSON.stringify(g.body)); assert.equal(g.body.balance, 1);
  const again = await call(adminV17.userGrant, { user: ad, params: { id: u.id }, body: { kind: 'SPINS', wheel: 'LUCKY', quantity: 1, reason: 'تعويض عطل', idempotencyKey: 'grant-spin-0001' } });
  assert.equal(again.body.replayed, true, 'the same grant twice is one grant');
  const c = await lucky.spin(u.id, { requestId: rid(), features: V2 });
  assert.equal(c.source, 'CREDIT');
  await assert.rejects(lucky.spin(u.id, { requestId: rid(), features: V2 }), (e) => e.code === 'DAILY_SPIN_LIMIT');
  assert.ok(rows('adminLog').some((l) => l.action === 'WHEEL_GRANT_SPINS' && l.details.reason === 'تعويض عطل'));
});

test('tests 6, 7, 14: winning VIP 7 days activates a real subscription, its perks and the wallet entry', async () => {
  await enableLucky();
  await updateSettings({ vipPro: { rewards: { dailyPoints: 20 } } }); // a VIP-only perk configured by the admin
  await onlyLucky({ label: 'VIP 7 أيام', type: 'VIP_DAYS', vipDays: 7 });
  const u = await user();
  await assert.rejects(vip.claimReward(fresh(u.id), 'DAILY'), (e) => e.code === 'VIP_REQUIRED');
  const t0 = Date.now();
  const s = await lucky.spin(u.id, { requestId: rid(), features: V2 });
  assert.equal(s.reward.type, 'VIP_DAYS'); assert.equal(s.reward.status, 'DELIVERED'); assert.equal(s.reward.policyApplied, 'NEW');
  const until = new Date(fresh(u.id).vipProUntil).getTime();
  assert.ok(Math.abs(until - (t0 + 7 * DAY)) < 60000, 'VIP ends 7 days from now');
  assert.ok(vip.isActive(fresh(u.id)));
  const sub = rows('vipSubscription').find((v) => v.userId === u.id);
  assert.equal(sub.status, 'ACTIVE'); assert.equal(sub.kind, 'WHEEL'); assert.equal(sub.method, 'wheel');
  assert.ok(s.vip && s.vip.active, 'the answer carries the VIP badge state');
  const perk = await vip.claimReward(fresh(u.id), 'DAILY');
  assert.equal(perk.points, 20, 'a VIP-only perk works right after the win');
  assert.ok(T.pushes.some((p) => p.userId === u.id && /VIP/.test(p.title)), 'the winner is notified');
  const wallet = await R.myRewards(u.id, {});
  assert.equal(wallet.items[0].type, 'VIP_DAYS'); assert.equal(wallet.summary.vipDaysWon, 7);
});

test('test 8: a VIP subscriber who wins 7 days gets them added to the current end (no shortening)', async () => {
  await enableLucky();
  await onlyLucky({ label: 'VIP 7', type: 'VIP_DAYS', vipDays: 7, existingVipPolicy: 'ADD_TO_END' });
  const u = await user();
  await vip.grant({ userId: u.id, days: 10, kind: 'ADMIN_GRANT' });
  const before = new Date(fresh(u.id).vipProUntil).getTime();
  const s = await lucky.spin(u.id, { requestId: rid(), features: V2 });
  assert.equal(s.reward.policyApplied, 'ADD_TO_END');
  assert.equal(new Date(fresh(u.id).vipProUntil).getTime(), before + 7 * DAY);
});

test('VIP policies: convert to points when chosen; upgrade moves to the next plan', async () => {
  await enableLucky();
  const u = await user();
  await vip.grant({ userId: u.id, days: 5, kind: 'ADMIN_GRANT', planKey: 'vip_monthly' });
  await onlyLucky({ label: 'VIP 3', type: 'VIP_DAYS', vipDays: 3, existingVipPolicy: 'CONVERT_TO_POINTS', fallbackPoints: 300n });
  const pts = fresh(u.id).points;
  const a = await lucky.spin(u.id, { requestId: rid(), features: V2 });
  assert.equal(a.reward.status, 'CONVERTED'); assert.equal(fresh(u.id).points, pts + 300n);
  await lucky.saveConfig({ dailySpinsLimit: 5 });
  await onlyLucky({ label: 'ترقية', type: 'VIP_UPGRADE', vipDays: 2 });
  const b = await lucky.spin(u.id, { requestId: rid(), features: V2 });
  assert.equal(b.reward.policyApplied, 'UPGRADE_PLAN');
  assert.equal(fresh(u.id).vipPlanKey, 'vip_pro', 'vip_monthly -> vip_pro');
});

test('test 9: a VIP discount win is a coupon that lowers the VIP price once and comes back if the request is rejected', async () => {
  await enableLucky({ dailySpinsLimit: 5 });
  await onlyLucky({ label: 'خصم 20%', type: 'VIP_DISCOUNT', discountPct: 20, rewardValidDays: 30, isOffer: true });
  const u = await user();
  const s = await lucky.spin(u.id, { requestId: rid(), features: V2 });
  assert.equal(s.reward.type, 'VIP_DISCOUNT'); assert.equal(s.reward.status, 'ACTIVE'); assert.equal(s.reward.discountPct, 20);
  const st = await call(vipCtrl.status, { user: fresh(u.id), method: 'GET' });
  assert.equal(st.body.discounts.length, 1);
  const plan = st.body.discounts[0].plans.find((p) => p.key === 'vip_monthly');
  assert.equal(plan.discountedPriceCents, Math.round(plan.priceCents * 0.8));
  const req1 = await call(vipCtrl.subscribe, { user: fresh(u.id), body: { planKey: 'vip_monthly', method: 'baridimob', transactionId: 'TX-DISC-1', discountRewardId: s.reward.id }, headers: { 'X-TIKBOZ-Channel': 'direct' } });
  assert.equal(req1.status, 201, JSON.stringify(req1.body));
  assert.equal(req1.body.subscription.priceCents, plan.discountedPriceCents);
  assert.equal(rows('wheelReward')[0].status, 'RESERVED');
  const twice = await call(vipCtrl.subscribe, { user: fresh(u.id), body: { planKey: 'vip_monthly', method: 'baridimob', transactionId: 'TX-DISC-2', discountRewardId: s.reward.id }, headers: { 'X-TIKBOZ-Channel': 'direct' } });
  assert.equal(twice.status, 409, 'a coupon cannot be reserved twice');
  const ad = await admin();
  await call(vipCtrl.actionAdmin, { user: ad, params: { id: req1.body.subscription.id }, body: { decision: 'REJECTED' } });
  assert.equal(rows('wheelReward')[0].status, 'ACTIVE', 'rejected request gives the coupon back');
  const req2 = await call(vipCtrl.subscribe, { user: fresh(u.id), body: { planKey: 'vip_monthly', method: 'baridimob', transactionId: 'TX-DISC-3', discountRewardId: s.reward.id }, headers: { 'X-TIKBOZ-Channel': 'direct' } });
  await call(vipCtrl.actionAdmin, { user: ad, params: { id: req2.body.subscription.id }, body: { decision: 'APPROVED' } });
  assert.equal(rows('wheelReward')[0].status, 'USED');
});

test('Play build: manual purchases are refused when the request comes from the Google Play build', async () => {
  const u = await user();
  const pkg = await T.fake.pointPackage.create({ data: { name: 'P', slug: 'p-play', points: 100n, priceCents: 100 } });
  const r = await call(packageCtrl.purchase, { user: u, body: { packageId: pkg.id, method: 'baridimob', transactionId: 'X1' }, headers: { 'X-TIKBOZ-Channel': 'play' } });
  assert.equal(r.status, 403); assert.equal(r.body.code, 'PLAY_BILLING_REQUIRED');
  const v = await call(vipCtrl.subscribe, { user: u, body: { planKey: 'vip_monthly', transactionId: 'X2' }, headers: { 'X-TIKBOZ-Channel': 'play' } });
  assert.equal(v.status, 403); assert.equal(v.body.code, 'PLAY_BILLING_REQUIRED');
});

test('an app before 1.7 must update before it can spin a wheel that has VIP prizes', async () => {
  await enableLucky();
  await onlyLucky({ label: 'VIP', type: 'VIP_DAYS', vipDays: 1 });
  const u = await user();
  await assert.rejects(lucky.spin(u.id, { requestId: rid(), features: new Set() }), (e) => e.statusCode === 426 && e.code === 'APP_UPDATE_REQUIRED');
  assert.equal(rows('spinLog').length, 0, 'nothing was used');
});

test('stock: the last unit goes to one winner, then the prize leaves the wheel', async () => {
  await enableLucky({ dailySpinsLimit: 5 });
  await T.fake.wheelPrize.deleteMany({});
  const rare = await luckyPrize({ label: 'VIP 30', type: 'VIP_DAYS', vipDays: 30, weight: 9900, stockTotal: 1 });
  await luckyPrize({ label: '5', type: 'POINTS', points: 5n, weight: 100 });
  const a = await user(); const b = await user();
  const sa = await lucky.spin(a.id, { requestId: rid(), features: V2 });
  // a won the rare prize with 99 % (or the 5 points with 1 %): either way the stock never goes negative
  const stockAfterA = rows('wheelPrize').find((p) => p.id === rare.id).stockUsed;
  if (sa.reward.type === 'VIP_DAYS') {
    assert.equal(stockAfterA, 1);
    const segs = await lucky.prizesFor(b.id);
    assert.ok(!segs.some((p) => p.id === rare.id), 'out of stock -> not shown');
    const sb = await lucky.spin(b.id, { requestId: rid(), features: V2 });
    assert.equal(sb.reward.type, 'POINTS');
  }
  assert.ok(rows('wheelPrize').find((p) => p.id === rare.id).stockUsed <= 1);
});

/* ------------------------------------------------------------------ referral wheel */

test('tests 2, 12, 13: referral wheel shows the needed referrals, refuses without them, gives a participation at 3', async () => {
  await refPrize({ label: '10 نقاط', type: 'POINTS', points: 10n, weight: 10000 });
  await enableReferral({ levels: [{ referrals: 3, spins: 1 }], repeat: true });
  const owner = await user();
  await qualifiedReferrals(owner, 2);
  let st = await rw.status(owner.id);
  assert.equal(st.enabled, true); assert.equal(st.prizes.length, 1);
  assert.equal(st.me.spinsAvailable, 0); assert.equal(st.me.referrals.nextLevel.missing, 1); assert.equal(st.me.canSpin, false);
  await assert.rejects(rw.spin(owner.id, rid(), Date.now(), V2), (e) => e.code === 'NOT_ENOUGH_INVITES');
  await qualifiedReferrals(owner, 1);
  st = await rw.status(owner.id);
  assert.equal(st.me.spinsAvailable, 1); assert.equal(st.me.canSpin, true);
  const s = await rw.spin(owner.id, rid(), Date.now(), V2);
  assert.equal(s.points, '10'); assert.equal(s.me.spinsAvailable, 0);
  await assert.rejects(rw.spin(owner.id, rid(), Date.now(), V2), (e) => e.code === 'NOT_ENOUGH_INVITES');
  assert.equal(rows('referralInvite').filter((i) => i.referrerId === owner.id).length, 3, 'referral history kept');
});

test('referral levels 10 => 3 and 20 => 5: 25 qualified referrals give 8 participations, each level once', async () => {
  await refPrize({ label: '5', type: 'POINTS', points: 5n, weight: 10000 });
  await enableReferral({ levels: [{ referrals: 10, spins: 3 }, { referrals: 20, spins: 5 }], repeat: false });
  const owner = await user();
  await qualifiedReferrals(owner, 25);
  const st = await rw.status(owner.id);
  assert.equal(st.me.spinsAvailable, 8);
  const again = await rw.status(owner.id);
  assert.equal(again.me.spinsAvailable, 8, 'looking again does not grant again');
  assert.equal(rows('wheelSpinCredit').filter((c) => c.source === 'REFERRAL_LEVEL').length, 2);
});

test('the rules epoch survives a fresh read (cache expiry, restart): the levels continue, they do not start over', async () => {
  await refPrize({ label: '10', type: 'POINTS', points: 10n, weight: 10000 });
  await enableReferral({ levels: [{ referrals: 3, spins: 1 }, { referrals: 5, spins: 1 }, { referrals: 10, spins: 3 }, { referrals: 20, spins: 5 }], repeat: true });
  const saved = (await rw.getConfig()).participation.epoch;
  const owner = await user();
  await qualifiedReferrals(owner, 12);
  let st = await rw.status(owner.id);
  assert.equal(st.me.spinsAvailable, 5, '3 => 1, 5 => 1, 10 => 3');
  assert.deepEqual([st.me.referrals.nextLevel.threshold, st.me.referrals.nextLevel.needed, st.me.referrals.nextLevel.have], [20, 10, 2], 'next: the level of 20 (10 more), 2 already there');
  // what a new process (or the 5-second cache expiry) sees
  rw._resetCacheForTests();
  const reread = await rw.getConfig({ fresh: true });
  assert.equal(reread.participation.epoch, saved, 'the stored epoch is kept on read');
  await qualifiedReferrals(owner, 3); // 15 referrals: still below the level of 20
  st = await rw.status(owner.id);
  assert.equal(st.me.spinsAvailable, 5, 'no level restarted from 3 after the re-read');
  assert.deepEqual([st.me.referrals.nextLevel.threshold, st.me.referrals.nextLevel.missing], [20, 5], 'still the level of 20, 5 missing');
  assert.equal(rows('wheelSpinCredit').filter((c) => c.userId === owner.id).every((c) => c.epoch === saved), true);
  // a client cannot move the epoch: an unchanged rule set keeps it, a changed one starts the next
  const same = await rw.saveConfig({ ...reread, participation: { ...reread.participation, epoch: 999 } });
  assert.equal(same.after.participation.epoch, saved);
  const changed = await rw.saveConfig({ ...reread, participation: { ...reread.participation, levels: [{ referrals: 4, spins: 1 }], epoch: 1 } });
  assert.equal(changed.after.participation.epoch, saved + 1);
});

test('new referrals only: after the rule change, older referrals do not count', async () => {
  await refPrize({ label: '5', type: 'POINTS', points: 5n, weight: 10000 });
  const owner = await user();
  await qualifiedReferrals(owner, 6);
  await enableReferral({ levels: [{ referrals: 3, spins: 1 }], repeat: true, countFrom: new Date(Date.now() + 1000).toISOString() });
  const st = await rw.status(owner.id);
  assert.equal(st.me.spinsAvailable, 0);
  assert.equal(st.participation.newReferralsOnly, true);
});

test('referral wheel delivers a VIP prize too (independent prize list)', async () => {
  await refPrize({ label: 'VIP 3 أيام', type: 'VIP_DAYS', vipDays: 3, weight: 10000 });
  await enableReferral({ levels: [{ referrals: 1, spins: 1 }], repeat: true });
  const owner = await user();
  await qualifiedReferrals(owner, 1);
  const s = await rw.spin(owner.id, rid(), Date.now(), V2);
  assert.equal(s.reward.type, 'VIP_DAYS');
  assert.ok(vip.isActive(fresh(owner.id)));
  assert.equal(rows('wheelPrize').length, 0, 'the lucky wheel prizes are untouched');
});

/* ------------------------------------------------------------------ admin */

test('admin prizes: validation per type, odds editor refuses a total other than 100 %', async () => {
  const ad = await admin();
  const bad = await call(adminV17.prizeCreate, { user: ad, params: { wheel: 'main' }, body: { label: 'VIP', type: 'VIP_DAYS' } });
  assert.equal(bad.status, 400); assert.equal(bad.body.code, 'PRIZE_VIP_DAYS');
  const p1 = await call(adminV17.prizeCreate, { user: ad, params: { wheel: 'main' }, body: { label: '5 نقاط', type: 'POINTS', points: 5, chancePct: 60 } });
  const p2 = await call(adminV17.prizeCreate, { user: ad, params: { wheel: 'main' }, body: { label: 'VIP 7', type: 'VIP_DAYS', vipDays: 7, chancePct: 40, isOffer: true, stockTotal: 10 } });
  assert.equal(p1.status, 201); assert.equal(p2.status, 201);
  const wrong = await call(adminV17.oddsSave, { user: ad, params: { wheel: 'main' }, body: { items: [{ id: p1.body.item.id, chancePct: 50 }, { id: p2.body.item.id, chancePct: 40 }] } });
  assert.equal(wrong.status, 400); assert.equal(wrong.body.code, 'ODDS_INVALID');
  const ok = await call(adminV17.oddsSave, { user: ad, params: { wheel: 'main' }, body: { items: [{ id: p1.body.item.id, chancePct: 75 }, { id: p2.body.item.id, chancePct: 25 }] } });
  assert.equal(ok.status, 200);
  const list = await call(adminV17.prizesList, { user: ad, params: { wheel: 'main' }, method: 'GET' });
  assert.equal(list.body.odds.valid, true); assert.equal(list.body.odds.totalPct, 100);
  assert.ok(rows('adminLog').some((l) => l.action === 'WHEEL_ODDS_SAVE'));
});

test('admin: safe delete keeps a prize that was already won; winners and participants are listed', async () => {
  const ad = await admin();
  await enableLucky({ dailySpinsLimit: 5 });
  const used = await onlyLucky({ label: '7', type: 'POINTS', points: 7n });
  const spare = await luckyPrize({ label: 'spare', type: 'POINTS', points: 1n, weight: 0, isActive: false });
  const u = await user();
  await lucky.spin(u.id, { requestId: rid(), features: V2 });
  const d1 = await call(adminV17.prizeDelete, { user: ad, params: { wheel: 'main', id: used.id }, method: 'DELETE' });
  assert.equal(d1.status, 409, 'the last active prize of a running wheel cannot go');
  await T.fake.wheelPrize.update({ where: { id: spare.id }, data: { weight: 100, isActive: true } });
  const d2 = await call(adminV17.prizeDelete, { user: ad, params: { wheel: 'main', id: used.id }, method: 'DELETE' });
  assert.equal(d2.body.archived, true);
  assert.ok(rows('wheelPrize').find((p) => p.id === used.id).deletedAt, 'kept for history');
  const w = await call(adminV17.winners, { user: ad, query: { wheel: 'LUCKY' }, method: 'GET' });
  assert.equal(w.body.total, 1); assert.equal(w.body.items[0].userId, u.id);
  const pa = await call(adminV17.participants, { user: ad, query: { wheel: 'LUCKY' }, method: 'GET' });
  assert.equal(pa.body.items[0].userId, u.id); assert.equal(pa.body.items[0].spins, 1);
});

test('admin individual control: VIP grant needs the vip permission; custom gift delivered; points revoked with a record', async () => {
  const ad = await admin();
  const mod = await user({ role: 'MODERATOR' });
  const u = await user();
  const denied = await call(adminV17.userGrant, { user: mod, params: { id: u.id }, body: { kind: 'VIP', days: 7, reason: 'هدية', idempotencyKey: 'grant-vip-mod-01' } });
  assert.equal(denied.status, 403);
  const g = await call(adminV17.userGrant, { user: ad, params: { id: u.id }, body: { kind: 'VIP', days: 7, reason: 'هدية للفائز', idempotencyKey: 'grant-vip-0001' } });
  assert.equal(g.status, 201, JSON.stringify(g.body)); assert.ok(vip.isActive(fresh(u.id)));
  const gift = await luckyPrize({ label: 'هاتف', type: 'CUSTOM', giftText: 'هاتف ذكي', weight: 0 });
  const gp = await call(adminV17.userGrant, { user: ad, params: { id: u.id }, body: { kind: 'PRIZE', wheel: 'LUCKY', prizeId: gift.id, reason: 'جائزة المسابقة', idempotencyKey: 'grant-gift-0001' } });
  assert.equal(gp.body.reward.status, 'PENDING');
  const del = await call(adminV17.rewardAction, { user: ad, params: { id: gp.body.reward.id }, body: { action: 'MARK_DELIVERED', reason: 'سُلّمت باليد' } });
  assert.equal(del.body.reward.status, 'DELIVERED');
  const gpts = await call(adminV17.userGrant, { user: ad, params: { id: u.id }, body: { kind: 'POINTS', points: 40, reason: 'تعويض', idempotencyKey: 'grant-pts-0001' } });
  const before = fresh(u.id).points;
  const rev = await call(adminV17.rewardAction, { user: ad, params: { id: gpts.body.reward.id }, body: { action: 'REVOKE_POINTS', reason: 'منح بالخطأ' } });
  assert.equal(rev.body.reward.status, 'CANCELLED'); assert.equal(fresh(u.id).points, before - 40n);
  assert.ok(rows('adminLog').some((l) => l.action === 'WHEEL_REWARD_REVOKE_POINTS' && l.details.reason === 'منح بالخطأ'));
});

test('settings: a VIP plan can map a discount % to a Google Play product', async () => {
  const s = await updateSettings({ vipPro: { plans: [{ key: 'vip_monthly', name: 'VIP', priceCents: 1000, durationDays: 30, enabled: true, discountProducts: { 20: 'vip_monthly_off20', 99: 'bad', 50: 'BAD ID' } }] } });
  assert.deepEqual(s.vipPro.plans[0].discountProducts, { 20: 'vip_monthly_off20' });
});
