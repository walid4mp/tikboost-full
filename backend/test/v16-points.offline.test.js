/**
 * TIKBOZ v1.6 — points engine, admin adjustments, "+5" task bonus rule, group grants, ledger.
 * Real services, in-memory Prisma (unique keys, serialised transactions). PostgreSQL-only behaviour (the
 * append-only trigger) is proven separately against a real PostgreSQL 16 (see test/sql).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const T = require('./helpers/offline');
const { adjustPoints } = require('../src/services/points.service');
const pointsAdmin = require('../src/services/pointsAdmin.service');
const taskBonus = require('../src/services/taskBonus.service');
const { getSettings, updateSettings } = require('../src/services/appSettings.service');

const rows = (m) => T.fake._state()[m];
let seq = 0;
async function user(over = {}) {
  seq += 1;
  return T.fake.user.create({ data: { email: `p${seq}-${Date.now()}@example.com`, name: `User ${seq}`, password: 'x', referralCode: `P${seq}X${Date.now()}`, deviceId: `d${seq}-${Date.now()}`.padEnd(40, 'x'), emailVerified: true, ...over } });
}
const admin = async () => user({ role: 'SUPER_ADMIN' });
const balance = (id) => rows('user').find((u) => u.id === id).points;

test.beforeEach(() => T.reset());

test('1. 20 concurrent +1 grants -> exactly +20 (no lost update), each with its own ledger row', async () => {
  const u = await user();
  await Promise.all(Array.from({ length: 20 }, (_, i) => adjustPoints(u.id, 1n, 'ADMIN_GRANT', { idempotencyKey: `c-${i}` })));
  assert.equal(balance(u.id), 20n);
  assert.equal(rows('pointLog').filter((l) => l.userId === u.id).length, 20);
});

test('2. a deduction can never make a balance negative', async () => {
  const u = await user({ points: 10n });
  await assert.rejects(() => adjustPoints(u.id, -11n, 'ADMIN_DEDUCT'), /INSUFFICIENT_POINTS/);
  assert.equal(balance(u.id), 10n);
});

test('3. same idempotency key twice -> paid once (double click / retry)', async () => {
  const u = await user();
  const a = await adjustPoints(u.id, 5n, 'ADMIN_GRANT', { idempotencyKey: 'once-1' });
  const b = await adjustPoints(u.id, 5n, 'ADMIN_GRANT', { idempotencyKey: 'once-1' });
  assert.equal(a._duplicate, false); assert.equal(b._duplicate, true);
  assert.equal(balance(u.id), 5n);
});

test('4. admin adjust: +5, +10, custom 100, deduct with reason; ledger has before/after, admin, reason', async () => {
  const a = await admin(); const u = await user();
  const k = () => `k-${Math.random().toString(36).slice(2, 12)}`;
  await pointsAdmin.adjustUser({ userId: u.id, type: 'GRANT', amount: 5, reason: 'مكافأة +5', idempotencyKey: k(), actor: a });
  await pointsAdmin.adjustUser({ userId: u.id, type: 'GRANT', amount: 10, reason: 'مكافأة +10', idempotencyKey: k(), actor: a });
  await pointsAdmin.adjustUser({ userId: u.id, type: 'GIFT', amount: '100', reason: 'هدية خاصة', idempotencyKey: k(), actor: a });
  const d = await pointsAdmin.adjustUser({ userId: u.id, type: 'DEDUCT', amount: 15, reason: 'تصحيح خطأ', idempotencyKey: k(), actor: a });
  assert.equal(balance(u.id), 100n);
  assert.equal(d.log.balanceBefore, '115'); assert.equal(d.log.balanceAfter, '100'); assert.equal(d.log.delta, '-15');
  const logs = rows('pointLog').filter((l) => l.userId === u.id);
  assert.equal(logs.length, 4);
  assert.ok(logs.every((l) => l.actorId === a.id && l.note && l.balanceBefore != null));
  assert.equal(rows('adminLog').filter((x) => x.target === u.id && x.action.startsWith('POINTS_')).length, 4, 'every change audited');
});

test('5. admin adjust validation: reason required, amount must be a positive integer, deduction > balance refused', async () => {
  const a = await admin(); const u = await user({ points: 3n });
  await assert.rejects(() => pointsAdmin.adjustUser({ userId: u.id, type: 'GRANT', amount: 5, reason: '', idempotencyKey: 'abcdefgh1', actor: a }), (e) => e.code === 'POINTS_REASON_REQUIRED');
  await assert.rejects(() => pointsAdmin.adjustUser({ userId: u.id, type: 'GRANT', amount: -5, reason: 'xxx', idempotencyKey: 'abcdefgh2', actor: a }), (e) => e.code === 'POINTS_BAD_AMOUNT');
  await assert.rejects(() => pointsAdmin.adjustUser({ userId: u.id, type: 'GRANT', amount: '1.5', reason: 'xxx', idempotencyKey: 'abcdefgh3', actor: a }), (e) => e.code === 'POINTS_BAD_AMOUNT');
  await assert.rejects(() => pointsAdmin.adjustUser({ userId: u.id, type: 'DEDUCT', amount: 4, reason: 'xxx', idempotencyKey: 'abcdefgh4', actor: a }), (e) => e.code === 'INSUFFICIENT_POINTS');
  assert.equal(balance(u.id), 3n);
});

test('6. "+5" rule: value comes from the server; admin changes it to 10 -> next task pays 10 (no app update)', async () => {
  const settings0 = await getSettings();
  assert.equal(settings0.taskBonus.points, 5, 'default +5');
  const exec = await user();
  const campaign = { type: 'FOLLOWERS', vipPriority: true, perTaskReward: 80n };
  assert.equal(taskBonus.rawBonus(settings0, exec, campaign), 5n);
  await updateSettings({ taskBonus: { points: 10 } });
  const s1 = await getSettings();
  assert.equal(taskBonus.rawBonus(s1, exec, campaign), 10n);
  assert.equal(s1.vipPro.bonusPerTask, 10, 'old field mirrored for older app versions');
  // only VIP campaigns by default
  assert.equal(taskBonus.rawBonus(s1, exec, { ...campaign, vipPriority: false }), 0n);
  // disabled
  await updateSettings({ taskBonus: { enabled: false } });
  assert.equal(taskBonus.rawBonus(await getSettings(), exec, campaign), 0n);
});

test('7. "+5" rule limits: per day and cool-down are enforced from the ledger; paid once per task', async () => {
  await updateSettings({ taskBonus: { maxPerDay: 2, cooldownSeconds: 0 } });
  const s = await getSettings();
  const exec = await user();
  const campaign = { type: 'LIKES', vipPriority: true, perTaskReward: 16n };
  for (let i = 0; i < 3; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    const b = await taskBonus.bonusFor(T.fake, { user: exec, campaign, settings: s });
    // eslint-disable-next-line no-await-in-loop
    if (b.points > 0n) await taskBonus.payBonus(exec.id, `task-${i}`, b.points);
  }
  assert.equal(rows('pointLog').filter((l) => l.userId === exec.id && l.kind === 'TASK_BONUS').length, 2, 'max 2 per day');
  await taskBonus.payBonus(exec.id, 'task-0', 5n);
  assert.equal(rows('pointLog').filter((l) => l.kind === 'TASK_BONUS').length, 2, 'the same task never pays the bonus twice');
  await updateSettings({ taskBonus: { maxPerDay: 0, cooldownSeconds: 3600 } });
  const lim = await taskBonus.limitState(T.fake, exec.id, await getSettings());
  assert.equal(lim.ok, false); assert.equal(lim.reason, 'COOLDOWN');
});

test('8. VIP executor gets the bonus of HIS plan (the perk shown in the shop) — enforced by the server', async () => {
  const s = await getSettings();
  const vip = await user({ vipProUntil: new Date(Date.now() + 5 * 86400000), vipPlanKey: 'vip_pro_monthly' });
  const plan = s.vipPro.plans.find((p) => p.key === 'vip_pro_monthly');
  assert.equal(taskBonus.rawBonus(s, vip, { type: 'VIEWS', vipPriority: true, perTaskReward: 4n }), BigInt(plan.bonusPerTask));
  const expired = await user({ vipProUntil: new Date(Date.now() - 1000), vipPlanKey: 'vip_pro_monthly' });
  assert.equal(taskBonus.rawBonus(s, expired, { type: 'VIEWS', vipPriority: true, perTaskReward: 4n }), 5n, 'expired VIP = regular user');
});

test('9. group grant: preview shows count + total; confirm token required; executes once; idempotent', async () => {
  const a = await admin();
  const users = [await user(), await user(), await user({ vipProUntil: new Date(Date.now() + 86400000) })];
  await user({ status: 'BANNED' });
  const input = { audience: { mode: 'ALL' }, amount: 50, reason: 'هدية العيد' };
  const p = await pointsAdmin.previewBatch(input);
  assert.equal(p.recipients, 3, 'banned + staff excluded');
  assert.equal(p.totalPoints, '150');
  await assert.rejects(() => pointsAdmin.createBatch({ ...input, idempotencyKey: 'batch-0001', confirm: 'wrong', actor: a }), (e) => e.code === 'BATCH_CONFIRM_MISMATCH');
  const r = await pointsAdmin.createBatch({ ...input, idempotencyKey: 'batch-0001', confirm: p.confirmToken, actor: a });
  assert.equal(r.batch.status, 'DONE'); assert.equal(r.batch.grantedUsers, 3);
  users.forEach((u) => assert.equal(balance(u.id), 50n));
  const again = await pointsAdmin.createBatch({ ...input, idempotencyKey: 'batch-0001', confirm: p.confirmToken, actor: a });
  assert.equal(again.duplicate, true);
  users.forEach((u) => assert.equal(balance(u.id), 50n, 'never twice'));
  // resume of a finished batch pays nobody again
  await pointsAdmin.processBatch(r.batch.id);
  users.forEach((u) => assert.equal(balance(u.id), 50n));
});

test('10. group grant to VIP only / regular only / one user / filter', async () => {
  const a = await admin();
  const vip = await user({ vipProUntil: new Date(Date.now() + 86400000) });
  const reg = await user();
  const p1 = await pointsAdmin.previewBatch({ audience: { mode: 'VIP' }, amount: 7, reason: 'vip only' });
  assert.equal(p1.recipients, 1);
  const r1 = await pointsAdmin.createBatch({ audience: { mode: 'VIP' }, amount: 7, reason: 'vip only', idempotencyKey: 'batch-vip-1', confirm: p1.confirmToken, actor: a });
  assert.equal(r1.batch.grantedUsers, 1); assert.equal(balance(vip.id), 7n); assert.equal(balance(reg.id), 0n);
  const p2 = await pointsAdmin.previewBatch({ audience: { mode: 'ONE', userIds: [reg.id] }, amount: 100, reason: 'one user' });
  assert.equal(p2.recipients, 1);
  const p3 = await pointsAdmin.previewBatch({ audience: { mode: 'FILTER', filter: { minPoints: 5 } }, amount: 1, reason: 'filter' });
  assert.equal(p3.recipients, 1, 'only the VIP has >= 5 points now');
});

test('11. ledger listing: filters by user and kind, shows actor', async () => {
  const a = await admin(); const u = await user();
  await pointsAdmin.adjustUser({ userId: u.id, type: 'GRANT', amount: 5, reason: 'ledger test', idempotencyKey: 'ledger-01', actor: a });
  const l = await pointsAdmin.ledger({ userId: u.id });
  assert.equal(l.total, 1);
  assert.equal(l.items[0].actor.id, a.id);
  assert.equal(l.items[0].kind, 'ADMIN_GRANT');
});
