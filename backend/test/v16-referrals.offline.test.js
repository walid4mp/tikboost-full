/**
 * TIKBOZ v1.6 — referral management (the owner's practical test 1–7):
 * user with 20 real referrals -> admin adds 10 -> 30 in the admin view AND in every app endpoint -> still 30 when
 * read again -> adjustment logged -> no fake user created -> no reward unless the admin allowed it.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const T = require('./helpers/offline');
const { call } = require('./helpers/http');
const referralAdmin = require('../src/services/referralAdmin.service');
const referralCtrl = require('../src/controllers/referral.controller');
const { updateSettings } = require('../src/services/appSettings.service');

const rows = (m) => T.fake._state()[m];
let seq = 0;
async function user(over = {}) {
  seq += 1;
  return T.fake.user.create({ data: { email: `r${seq}-${Date.now()}@example.com`, name: `Ref ${seq}`, password: 'x', referralCode: `RF${seq}X${Date.now()}`, deviceId: `rd${seq}-${Date.now()}`.padEnd(40, 'x'), emailVerified: true, ...over } });
}
async function withRealReferrals(count) {
  const owner = await user();
  for (let i = 0; i < count; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    const friend = await user({ referredById: owner.id });
    // eslint-disable-next-line no-await-in-loop
    await T.fake.referralInvite.create({ data: { referrerId: owner.id, refereeId: friend.id, status: 'QUALIFIED', qualifiedAt: new Date() } });
  }
  return owner;
}
const fresh = (id) => rows('user').find((u) => u.id === id);
const key = () => `k-${Math.random().toString(36).slice(2, 12)}`;

test.beforeEach(() => T.reset());

test('practical 1-7: 20 real + admin adds 10 -> 30 everywhere, persistent, logged, no fake users, no unauthorised reward', async () => {
  const admin = await user({ role: 'SUPER_ADMIN' });
  const owner = await withRealReferrals(20);
  const usersBefore = rows('user').length;
  const pointsBefore = fresh(owner.id).points;

  // 1-2. admin adds 10
  const r = await referralAdmin.adjust({ userId: owner.id, op: 'ADD', amount: 10, reason: 'تعويض حملة الإحالات', idempotencyKey: key(), actor: admin });
  assert.equal(r.adjustment.countBefore, 20);
  assert.equal(r.adjustment.countAfter, 30);
  assert.equal(r.adjustment.type, 'ADMIN_ADJUSTMENT');
  assert.equal(r.adjustment.countsForRewards, false, 'default: admin additions do not count for rewards');

  // 3. admin view and the app endpoints show 30
  const view = await referralAdmin.adminView(owner.id);
  assert.equal(view.stats.successfulCount, 30);
  assert.equal(view.stats.real.qualified, 20);
  const app = await call(referralCtrl.summary, { user: fresh(owner.id) });
  assert.equal(app.status, 200);
  assert.equal(app.body.friends, 30, 'referrals page: invited');
  assert.equal(app.body.successful, 30, 'referrals page: successful');
  assert.equal(app.body.adminAdjusted, 10);

  // 4. "reopen the app": a new read from the database is still 30
  const again = await call(referralCtrl.summary, { user: fresh(owner.id) });
  assert.equal(again.body.successful, 30);

  // 5. the change is in the adjustment log and the audit log
  assert.equal(view.adjustments.length, 1);
  assert.equal(view.adjustments[0].actor.id, admin.id);
  assert.equal(rows('adminLog').filter((l) => l.action === 'REFERRAL_ADD' && l.target === owner.id).length, 1);

  // 6. no fake users and no fake invites
  assert.equal(rows('user').length, usersBefore);
  assert.equal(rows('referralInvite').filter((i) => i.referrerId === owner.id).length, 20);
  assert.equal(view.referees.length, 20, 'only real people are listed');

  // 7. no reward without permission
  assert.equal(fresh(owner.id).points, pointsBefore);
  assert.equal(view.stats.rewardCount, 20, 'rewards / competitions still count the real 20');
});

test('the same request twice (double click) is applied once', async () => {
  const admin = await user({ role: 'SUPER_ADMIN' });
  const owner = await withRealReferrals(2);
  const k = key();
  const a = await referralAdmin.adjust({ userId: owner.id, op: 'ADD', amount: 5, reason: 'double click', idempotencyKey: k, actor: admin });
  const b = await referralAdmin.adjust({ userId: owner.id, op: 'ADD', amount: 5, reason: 'double click', idempotencyKey: k, actor: admin });
  assert.equal(a.duplicate, false); assert.equal(b.duplicate, true);
  assert.equal(fresh(owner.id).referralAdjustTotal, 5);
});

test('deduct / set / reset: counts never go below zero, RESET needs typed confirmation', async () => {
  const admin = await user({ role: 'SUPER_ADMIN' });
  const owner = await withRealReferrals(3);
  const d = await referralAdmin.adjust({ userId: owner.id, op: 'DEDUCT', amount: 50, reason: 'fraud found', idempotencyKey: key(), actor: admin });
  assert.equal(d.adjustment.countAfter, 0);
  const s = await referralAdmin.adjust({ userId: owner.id, op: 'SET', amount: 12, reason: 'correction', idempotencyKey: key(), actor: admin });
  assert.equal(s.adjustment.countBefore, 0); assert.equal(s.adjustment.countAfter, 12); assert.equal(s.adjustment.type, 'CORRECTION');
  await assert.rejects(() => referralAdmin.adjust({ userId: owner.id, op: 'RESET', reason: 'start over', idempotencyKey: key(), actor: admin }), (e) => e.code === 'REFERRAL_RESET_CONFIRM');
  const z = await referralAdmin.adjust({ userId: owner.id, op: 'RESET', reason: 'start over', confirm: 'RESET', idempotencyKey: key(), actor: admin });
  assert.equal(z.adjustment.countAfter, 0); assert.equal(z.adjustment.type, 'RESET');
  await assert.rejects(() => referralAdmin.adjust({ userId: owner.id, op: 'ADD', amount: 1, reason: '', idempotencyKey: key(), actor: admin }), (e) => e.code === 'REFERRAL_REASON_REQUIRED');
});

test('admin allows the adjustment to count for rewards -> milestone reward paid ONCE, logged on the adjustment', async () => {
  await updateSettings({ referralProgram: { milestonesEnabled: true, milestones: [{ count: 5, points: 500 }, { count: 10, points: 1500 }] } });
  const admin = await user({ role: 'SUPER_ADMIN' });
  const owner = await withRealReferrals(4);
  const r = await referralAdmin.adjust({ userId: owner.id, op: 'ADD', amount: 6, reason: 'event bonus', countsForRewards: true, idempotencyKey: key(), actor: admin });
  assert.equal(r.adjustment.rewardGranted, true);
  assert.equal(r.adjustment.rewardPoints, 2000n, 'milestones 5 and 10 reached (4 real + 6)');
  assert.equal(fresh(owner.id).points, 2000n);
  // reaching the same milestones again never pays twice
  await referralAdmin.adjust({ userId: owner.id, op: 'DEDUCT', amount: 6, reason: 'undo', countsForRewards: true, idempotencyKey: key(), actor: admin });
  await referralAdmin.adjust({ userId: owner.id, op: 'ADD', amount: 6, reason: 'redo', countsForRewards: true, idempotencyKey: key(), actor: admin });
  assert.equal(fresh(owner.id).points, 2000n);
  assert.equal(rows('referralMilestoneAward').filter((m) => m.userId === owner.id).length, 2);
});

test('referral wheel uses only reward-eligible adjustments; the leaderboard includes them', async () => {
  const rw = require('../src/services/referralWheel.service');
  rw._resetCache && rw._resetCache();
  const admin = await user({ role: 'SUPER_ADMIN' });
  const owner = await withRealReferrals(1);
  await referralAdmin.adjust({ userId: owner.id, op: 'ADD', amount: 4, reason: 'display only', countsForRewards: false, idempotencyKey: key(), actor: admin });
  await referralAdmin.adjust({ userId: owner.id, op: 'ADD', amount: 2, reason: 'counts', countsForRewards: true, idempotencyKey: key(), actor: admin });
  const st = await rw.status(owner.id);
  const me = st.me || st;
  assert.equal(me.totalInvites ?? me.qualifiedInvites, 3, '1 real + 2 eligible');
  assert.equal(me.displayInvites, 7, '1 real + 6 adjusted (display)');
});
