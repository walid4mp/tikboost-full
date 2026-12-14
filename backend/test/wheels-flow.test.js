/**
 * Offline end-to-end tests of the lucky wheel, referral wheel, invite accounting, leaderboard,
 * schedule gating, contest settlement and the admin endpoints. Real services/controllers run on the
 * in-memory Prisma stand-in (test/helpers). PostgreSQL row locks are emulated by serialised transactions.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const T = require('./helpers/offline');
const { call } = require('./helpers/http');

const auth = require('../src/controllers/auth.controller');
const adminCtrl = require('../src/controllers/admin.controller');
const wa = require('../src/controllers/wheelAdmin.controller');
const lucky = require('../src/services/luckyWheel.service');
const rw = require('../src/services/referralWheel.service');
const scheduler = require('../src/services/scheduler.service');

const rows = (m) => T.fake._state()[m];
const admin = { id: 'admin-1', role: 'ADMIN', lastIp: '198.51.100.1' };
const rid = (() => { let n = 0; return () => `req-${String(++n).padStart(6, '0')}-abcdef`; })();
const DEV = (n) => `device-${String(n).padStart(3, '0')}-`.padEnd(40, 'x');
const iso = (s) => Date.parse(s);

test.beforeEach(() => T.reset());

async function mkUser(email, extra = {}) {
  // Every real account is created with its own install id (signup requires deviceId); see the shared-device test below.
  return T.fake.user.create({ data: { email, name: email.split('@')[0], password: 'x', referralCode: `RC${Math.random().toString(36).slice(2, 8).toUpperCase()}`, deviceId: `dev-${email}-${'x'.repeat(32)}`, emailVerified: true, emailVerifiedAt: new Date(), ...extra } });
}
const balance = async (id) => (await T.fake.user.findUnique({ where: { id } })).points;

/** Registers + verifies a referee through the REAL signup/verify flow using the referrer's code. */
async function invite(referrer, n, devNo) {
  const email = `friend${n}@example.com`;
  const s = await call(auth.signup, { body: { email, password: 'Passw0rd!', name: `Friend ${n}`, deviceId: DEV(devNo ?? n + 10), referralCode: referrer.referralCode }, ip: `198.51.100.${n}` });
  assert.equal(s.status, 201, JSON.stringify(s.body));
  const v = await call(auth.verifyEmail, { body: { email, code: T.lastCode('verify', email), deviceId: DEV(devNo ?? n + 10) }, ip: `198.51.100.${n}` });
  assert.equal(v.status, 200, JSON.stringify(v.body));
  return rows('user').find((u) => u.email === email);
}
async function addRefPrize(over = {}) {
  const r = await call(wa.refPrizeCreate, { user: admin, body: { label: 'خمسمئة نقطة', points: 500, weight: 10, type: 'POINTS', ...over } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.prize;
}
async function refConfig(over) {
  const r = await call(wa.refPutConfig, { user: admin, body: over });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.config;
}

/* ====================================================== main lucky wheel */

test('8-9. admin adds a prize, changes its odds; chance % is computed by the server', async () => {
  const a = await call(adminCtrl.createWheelPrize, { user: admin, body: { label: '100 نقطة', points: 100, weight: 75 } });
  const b = await call(adminCtrl.createWheelPrize, { user: admin, body: { label: 'هدية', type: 'GIFT', giftText: 'قسيمة هدية', weight: 25 } });
  assert.equal(a.status, 200); assert.equal(b.body.prize.type, 'GIFT');
  let list = await call(adminCtrl.listWheelPrizes, { user: admin });
  assert.deepEqual(list.body.items.map((i) => i.chancePct), [75, 25]);
  await call(adminCtrl.updateWheelPrize, { user: admin, params: { id: a.body.prize.id }, body: { weight: 25 } });
  list = await call(adminCtrl.listWheelPrizes, { user: admin });
  assert.deepEqual(list.body.items.map((i) => i.chancePct), [50, 50]);
  assert.ok(rows('adminLog').some((l) => l.action === 'WHEEL_PRIZE_UPDATE'), 'admin change is audited');
});

test('10. spin pays exactly once; retry/duplicate requestId never pays twice (even in parallel)', async () => {
  const u = await mkUser('a@example.com');
  await T.fake.wheelPrize.create({ data: { label: '300', points: 300n, weight: 10 } });
  const id = rid();
  const r1 = await lucky.spin(u.id, { requestId: id });
  assert.equal(r1.replayed, false); assert.equal(r1.points, '300'); assert.equal(r1.balance, '300');
  const r2 = await lucky.spin(u.id, { requestId: id });
  assert.equal(r2.replayed, true); assert.equal(r2.prize.id, r1.prize.id); assert.equal(r2.balance, '300');
  assert.equal(await balance(u.id), 300n);
  assert.equal(rows('spinLog').length, 1); assert.equal(rows('pointLog').filter((p) => p.reason === 'SPIN_REWARD').length, 1);

  // five parallel taps with ONE requestId (flaky network retry storm) -> one payout
  const u2 = await mkUser('b@example.com');
  const pid = rid();
  const out = await Promise.all([1, 2, 3, 4, 5].map(() => lucky.spin(u2.id, { requestId: pid }).catch((e) => ({ err: e.code }))));
  assert.equal(out.filter((o) => o.replayed === false).length, 1);
  assert.equal(await balance(u2.id), 300n);
  // another account cannot reuse someone else's requestId
  await assert.rejects(lucky.spin(u2.id, { requestId: id }), (e) => e.code === 'REQUEST_ID_CONFLICT');
  await assert.rejects(lucky.spin(u2.id, { requestId: 'x' }), (e) => e.code === 'REQUEST_ID_REQUIRED');
});

test('plays per period: the limit is enforced server-side and frees up after the period', async () => {
  const u = await mkUser('a@example.com');
  await T.fake.wheelPrize.create({ data: { label: '10', points: 10n, weight: 1 } });
  await lucky.saveConfig({ dailySpinsLimit: 2, periodHours: 24 });
  await lucky.spin(u.id, { requestId: rid() }); await lucky.spin(u.id, { requestId: rid() });
  await assert.rejects(lucky.spin(u.id, { requestId: rid() }), (e) => e.code === 'DAILY_SPIN_LIMIT' && !!e.data.nextAvailableAt);
  rows('spinLog')[0].createdAt = new Date(Date.now() - 25 * 3600000); // first spin older than the period
  const ok = await lucky.spin(u.id, { requestId: rid() });
  assert.equal(ok.replayed, false);
  // parallel taps with different ids at the limit: never exceed it
  const u2 = await mkUser('c@example.com');
  const res = await Promise.all(Array.from({ length: 6 }, () => lucky.spin(u2.id, { requestId: rid() }).then(() => 'ok', (e) => e.code)));
  assert.equal(res.filter((x) => x === 'ok').length, 2);
});

test('enable/disable, start and end dates, total-plays limit', async () => {
  const u = await mkUser('a@example.com');
  await T.fake.wheelPrize.create({ data: { label: '10', points: 10n, weight: 1 } });
  await lucky.saveConfig({ enabled: false });
  await assert.rejects(lucky.spin(u.id, { requestId: rid() }), (e) => e.code === 'WHEEL_DISABLED');
  await lucky.saveConfig({ enabled: true, startsAt: new Date(Date.now() + 3600000).toISOString(), endsAt: null });
  await assert.rejects(lucky.spin(u.id, { requestId: rid() }), (e) => e.code === 'WHEEL_NOT_STARTED');
  await lucky.saveConfig({ startsAt: null, endsAt: new Date(Date.now() - 1000).toISOString() });
  await assert.rejects(lucky.spin(u.id, { requestId: rid() }), (e) => e.code === 'WHEEL_ENDED');
  await lucky.saveConfig({ startsAt: null, endsAt: null, dailySpinsLimit: 50, maxTotalSpinsPerUser: 2 });
  await lucky.spin(u.id, { requestId: rid() }); await lucky.spin(u.id, { requestId: rid() });
  await assert.rejects(lucky.spin(u.id, { requestId: rid() }), (e) => e.code === 'TOTAL_SPIN_LIMIT');
  const bad = await call(wa.mainPutConfig, { user: admin, body: { startsAt: '2026-12-10', endsAt: '2026-12-01' } });
  assert.equal(bad.status, 400);
});

test('prize odds are applied by the server: weight 0 can never win, a GIFT pays no points', async () => {
  const u = await mkUser('a@example.com');
  await lucky.saveConfig({ dailySpinsLimit: 100 });
  await T.fake.wheelPrize.create({ data: { label: 'never', points: 999n, weight: 0 } });
  await T.fake.wheelPrize.create({ data: { label: 'gift', type: 'GIFT', giftText: 'Gift card', points: 0n, weight: 1 } });
  for (let i = 0; i < 20; i++) {
    const r = await lucky.spin(u.id, { requestId: rid() });
    assert.equal(r.prize.label, 'gift'); assert.equal(r.prize.giftText, 'Gift card'); assert.equal(r.points, '0');
  }
  assert.equal(await balance(u.id), 0n);
});

test('11. admin sees spin log, per-user counts, top prizes, totals and a safe CSV export', async () => {
  const u1 = await mkUser('a@example.com'); const u2 = await mkUser('=cmd@example.com', { name: '=HYPERLINK("x")' });
  await lucky.saveConfig({ dailySpinsLimit: 10 });
  await T.fake.wheelPrize.create({ data: { label: 'Gold', points: 200n, weight: 1 } });
  for (let i = 0; i < 3; i++) await lucky.spin(u1.id, { requestId: rid() });
  await lucky.spin(u2.id, { requestId: rid() });
  const st = await call(wa.mainStats, { user: admin });
  assert.equal(st.body.participants, 2); assert.equal(st.body.totalSpins, 4); assert.equal(st.body.totalPointsDistributed, '800');
  assert.deepEqual(st.body.perUser.map((p) => [p.email, p.spins, p.points]), [['a@example.com', 3, '600'], ['=cmd@example.com', 1, '200']]);
  assert.equal(st.body.topPrizes[0].label, 'Gold'); assert.equal(st.body.topPrizes[0].wins, 4);
  const log = await call(wa.mainSpins, { user: admin, query: {} });
  assert.equal(log.body.total, 4); assert.equal(log.body.items[0].points, '200');
  assert.ok(log.body.items.every((i) => i.prize === 'Gold' && i.email && i.name), 'spin log carries user + prize names (joined)');
  const found = await call(wa.mainSpins, { user: admin, query: { q: 'CMD' } }); // case-insensitive search through the user relation
  assert.equal(found.body.total, 1); assert.equal(found.body.items[0].email, '=cmd@example.com');
  assert.equal((await call(wa.mainSpins, { user: admin, query: { q: 'nobody-matches' } })).body.total, 0);
  const csv = await call(wa.mainExport, { user: admin, query: {} });
  assert.match(csv.res.headers['Content-Disposition'], /tikboz-lucky-wheel-\d{4}-\d{2}-\d{2}\.csv/);
  assert.ok(csv.body.includes(",'=cmd@example.com,"), 'e-mail starting with = is neutralised in the CSV');
  assert.ok(csv.body.includes(`"'=HYPERLINK(""x"")"`), 'formula in a name is neutralised and quoted');
  assert.ok(csv.body.includes(',Gold,POINTS,200,'), 'prize name and points are exported');
});

/* ====================================================== referral wheel */

test('12-15. invites qualify only after e-mail verification; threshold, consumption, history kept', async () => {
  const boss = await mkUser('boss@example.com');
  await addRefPrize({ points: 500, weight: 1 });
  await refConfig({ enabled: true, requiredInvites: 3, schedule: { type: 'ALWAYS' }, leaderboard: { enabled: true, size: 10, winnersCount: 0 } });

  // signup WITHOUT verification: the invite exists but is PENDING and does not count
  const s = await call(auth.signup, { body: { email: 'pending@example.com', password: 'Passw0rd!', name: 'P', deviceId: DEV(50), referralCode: boss.referralCode }, ip: '198.51.100.50' });
  assert.equal(s.status, 201);
  let st = await rw.status(boss.id);
  assert.equal(st.me.pendingInvites, 1); assert.equal(st.me.qualifiedInvites, 0); assert.equal(st.me.invitedTotal, 1);
  await assert.rejects(rw.spin(boss.id, rid()), (e) => e.code === 'NOT_ENOUGH_INVITES');

  await invite(boss, 1); await invite(boss, 2);
  st = await rw.status(boss.id);
  assert.equal(st.me.availableInvites, 2); assert.equal(st.me.canSpin, false);
  await assert.rejects(rw.spin(boss.id, rid()), (e) => e.code === 'NOT_ENOUGH_INVITES' && e.data.available === 2 && e.data.required === 3);

  await invite(boss, 3);
  st = await rw.status(boss.id);
  assert.equal(st.me.availableInvites, 3); assert.equal(st.me.canSpin, true); assert.equal(st.me.progressPct, 100);

  const r = await rw.spin(boss.id, rid());
  assert.equal(r.points, '500');
  assert.equal(r.me.availableInvites, 0, 'available counter returns to 0 after the spin');
  assert.equal(r.me.totalInvites, 3, 'historical total stays visible');
  assert.equal(r.me.consumedInvites, 3); assert.equal(r.me.spinsCount, 1);
  assert.equal(r.me.wins.length, 1);
  await assert.rejects(rw.spin(boss.id, rid()), (e) => e.code === 'NOT_ENOUGH_INVITES');

  // collecting again: 2 more invites are not enough, the third re-enables the wheel
  await invite(boss, 4); await invite(boss, 5);
  st = await rw.status(boss.id);
  assert.equal(st.me.availableInvites, 2); assert.equal(st.me.totalInvites, 5);
  await invite(boss, 6);
  st = await rw.status(boss.id);
  assert.equal(st.me.availableInvites, 3); assert.equal(st.me.totalInvites, 6); assert.equal(st.me.canSpin, true);
});

test('spec example: 250 historical, 100 required, 200 used -> 50 available', async () => {
  const boss = await mkUser('boss@example.com');
  await addRefPrize({ points: 10, weight: 1 });
  await refConfig({ enabled: true, requiredInvites: 100, schedule: { type: 'ALWAYS' } });
  const bulk = [];
  for (let i = 0; i < 250; i++) bulk.push(mkUser(`bulk${i}@example.com`).then((u) => T.fake.referralInvite.create({ data: { referrerId: boss.id, refereeId: u.id, status: 'QUALIFIED', qualifiedAt: new Date() } })));
  await Promise.all(bulk);
  await rw.spin(boss.id, rid()); await rw.spin(boss.id, rid());
  const st = await rw.status(boss.id);
  assert.deepEqual([st.me.totalInvites, st.config.requiredInvites, st.me.consumedInvites, st.me.availableInvites], [250, 100, 200, 50]);
});

test('spin is idempotent and atomic: duplicate requestId, parallel taps with one spin available', async () => {
  const boss = await mkUser('boss@example.com');
  await addRefPrize({ points: 700, weight: 1 });
  await refConfig({ enabled: true, requiredInvites: 2, schedule: { type: 'ALWAYS' } });
  await invite(boss, 1); await invite(boss, 2);
  const id = rid();
  const first = await rw.spin(boss.id, id);
  const again = await rw.spin(boss.id, id);
  assert.equal(again.replayed, true); assert.equal(again.me.consumedInvites, 2);
  assert.equal(await balance(boss.id), 700n + (await referralBonus(boss.id)));
  assert.equal(rows('referralSpin').length, 1);

  // two invites again, then a burst of 6 different requestIds: exactly one spin can happen
  await invite(boss, 3); await invite(boss, 4);
  const results = await Promise.all(Array.from({ length: 6 }, () => rw.spin(boss.id, rid()).then(() => 'ok', (e) => e.code)));
  assert.equal(results.filter((x) => x === 'ok').length, 1);
  assert.ok(first.success);
  assert.equal(rows('referralSpin').length, 2);
  assert.equal(rows('pointLog').filter((p) => p.refType === 'ReferralSpin').length, 2, 'one payout per spin row');
});
async function referralBonus(id) {
  return rows('pointLog').filter((p) => p.userId === id && p.reason === 'REFERRAL_BONUS').reduce((s, p) => s + p.delta, 0n);
}

test('self-invites, duplicates, same-device farming and unverified accounts never count', async () => {
  const boss = await mkUser('boss@example.com', { deviceId: DEV(1) });
  await addRefPrize();
  await refConfig({ enabled: true, requiredInvites: 1, schedule: { type: 'ALWAYS' }, eligibility: { blockSameDevice: true } });
  // invalid referral code is refused
  const bad = await call(auth.signup, { body: { email: 'x@example.com', password: 'Passw0rd!', name: 'X', deviceId: DEV(60), referralCode: 'NOPE1234' } });
  assert.equal(bad.status, 400);
  // same device as the referrer: signup is allowed? the device already belongs to a verified account -> refused
  const same = await call(auth.signup, { body: { email: 'self@example.com', password: 'Passw0rd!', name: 'S', deviceId: DEV(1), referralCode: boss.referralCode } });
  assert.equal(same.status, 409);
  // the invite table cannot hold the same referee twice and a user cannot invite itself
  const f = await invite(boss, 1);
  await assert.rejects(T.fake.referralInvite.create({ data: { referrerId: boss.id, refereeId: f.id } }), (e) => e.code === 'P2002');
  const res = await rw.registerInvite(T.fake, { referrer: boss, referee: boss, cfg: await rw.getConfig() });
  assert.equal(res, null);
  assert.equal((await rw.userCounts(T.fake, boss.id)).qualified, 1);
  // admin can reject a suspicious invite -> it stops counting immediately
  const inv = rows('referralInvite')[0];
  const rej = await call(wa.refInviteReject, { user: admin, params: { id: inv.id }, body: { reason: 'fake account' } });
  assert.equal(rej.status, 200);
  assert.equal((await rw.userCounts(T.fake, boss.id)).qualified, 0);
  assert.equal((await call(wa.refInviteReject, { user: admin, params: { id: inv.id }, body: { reason: 'again' } })).status, 404);
});

test('admin conditions: minimum account age and completed tasks keep the invite PENDING until met', async () => {
  const boss = await mkUser('boss@example.com');
  await addRefPrize();
  await refConfig({ enabled: true, requiredInvites: 1, schedule: { type: 'ALWAYS' }, eligibility: { minCompletedTasks: 2, minAccountAgeHours: 24 } });
  const f = await invite(boss, 1);
  assert.equal((await rw.userCounts(T.fake, boss.id)).qualified, 0);
  assert.equal(await rw.sweepPending(), 0, 'neither condition met yet');
  rows('user').find((u) => u.id === f.id).emailVerifiedAt = new Date(Date.now() - 25 * 3600000);
  assert.equal(await rw.sweepPending(), 0, 'age ok but tasks missing');
  const camp = await T.fake.campaign.create({ data: { ownerId: boss.id } });
  await T.fake.task.create({ data: { campaignId: camp.id, executorId: f.id, status: 'VERIFIED' } });
  const camp2 = await T.fake.campaign.create({ data: { ownerId: boss.id } });
  await T.fake.task.create({ data: { campaignId: camp2.id, executorId: f.id, status: 'VERIFIED' } });
  assert.equal(await rw.sweepPending(), 1);
  assert.equal((await rw.userCounts(T.fake, boss.id)).qualified, 1);
  assert.equal(await rw.sweepPending(), 0, 'already qualified, not counted twice');
});

test('the background sweep never counts unverified, banned, deleted or self referees', async () => {
  const boss = await mkUser('boss@example.com');
  await addRefPrize();
  await refConfig({ enabled: true, requiredInvites: 1, schedule: { type: 'ALWAYS' } });
  const ok = await mkUser('ok@example.com');
  const unverified = await mkUser('unverified@example.com', { emailVerified: false, emailVerifiedAt: null });
  const banned = await mkUser('banned@example.com', { status: 'BANNED' });
  const deleted = await mkUser('deleted@example.com', { deletedAt: new Date() });
  for (const u of [ok, unverified, banned, deleted]) await T.fake.referralInvite.create({ data: { referrerId: boss.id, refereeId: u.id, status: 'PENDING' } });
  await T.fake.referralInvite.create({ data: { referrerId: boss.id, refereeId: boss.id, status: 'PENDING' } });
  assert.equal(await rw.sweepPending(), 1, 'only the verified, active, real friend is promoted');
  const st = (u) => rows('referralInvite').find((i) => i.refereeId === u.id && i.referrerId === boss.id).status;
  assert.deepEqual([st(ok), st(unverified), st(banned), st(deleted)], ['QUALIFIED', 'PENDING', 'PENDING', 'PENDING']);
  assert.equal((await rw.userCounts(T.fake, boss.id)).qualified, 1);
  assert.equal(await rw.sweepPending(), 0, 'idempotent: nothing is counted twice');
});

test('v1.8: a referee on the referrer\'s device or with no install of its own is rejected by the sweep, never counted or paid', async () => {
  const boss = await mkUser('boss@example.com', { deviceId: 'shared-phone-'.padEnd(40, '0') });
  await addRefPrize();
  await refConfig({ enabled: true, requiredInvites: 1, schedule: { type: 'ALWAYS' } });
  const twin = await mkUser('twin@example.com', { deviceId: null });
  const before = await balance(boss.id);
  await T.fake.referralInvite.create({ data: { referrerId: boss.id, refereeId: twin.id, status: 'PENDING' } });
  assert.equal(await rw.sweepPending(), 0);
  const inv = rows('referralInvite').find((i) => i.refereeId === twin.id);
  assert.equal(inv.status, 'REJECTED'); assert.equal(inv.rejectReason, 'NO_OWN_DEVICE');
  assert.equal(await balance(boss.id), before, 'no referral bonus for a rejected invite');
  assert.equal((await rw.userCounts(T.fake, boss.id)).qualified, 0);
});

test('17. schedule: closed outside the window, open inside it, honours start/end and the per-round limit', async () => {
  const boss = await mkUser('boss@example.com');
  await addRefPrize({ points: 100, weight: 1 });
  const bulk = [];
  for (let i = 0; i < 4; i++) bulk.push(mkUser(`f${i}@example.com`).then((u) => T.fake.referralInvite.create({ data: { referrerId: boss.id, refereeId: u.id, status: 'QUALIFIED', qualifiedAt: new Date() } })));
  await Promise.all(bulk);
  await refConfig({ enabled: true, requiredInvites: 1, maxSpinsPerUserPerRound: 1, schedule: { type: 'WEEKLY', weekday: 4, timeOfDay: '20:00', timezone: 'Africa/Algiers', windowMinutes: 60 } });
  const thursday2030 = iso('2026-12-03T19:30:00Z'); // 20:30 Algiers
  const wednesday = iso('2026-12-02T19:30:00Z');
  await assert.rejects(rw.spin(boss.id, rid(), wednesday), (e) => e.code === 'REFERRAL_WHEEL_CLOSED' && e.data.nextOpenAt === '2026-12-03T19:00:00.000Z');
  const st = await rw.status(boss.id, wednesday);
  assert.equal(st.schedule.state, 'CLOSED'); assert.equal(st.schedule.secondsToNextOpen, 84600); assert.equal(st.schedule.label, 'كل الخميس 20:00');
  assert.equal(st.me.canSpin, true);
  const open = await rw.status(boss.id, thursday2030);
  assert.equal(open.schedule.isOpen, true); assert.equal(open.schedule.secondsToClose, 1800);
  await rw.spin(boss.id, rid(), thursday2030);
  await assert.rejects(rw.spin(boss.id, rid(), thursday2030 + 60000), (e) => e.code === 'ROUND_SPIN_LIMIT');
  const nextWeek = iso('2026-12-10T19:10:00Z');
  const r = await rw.spin(boss.id, rid(), nextWeek);
  assert.equal(r.replayed, false, 'a new round allows a new spin');
  await assert.rejects(rw.spin(boss.id, rid(), iso('2026-12-10T21:00:00Z')), (e) => e.code === 'REFERRAL_WHEEL_CLOSED');

  await refConfig({ startsAt: '2026-12-20T00:00:00Z', endsAt: '2026-12-31T00:00:00Z', schedule: { type: 'ALWAYS' } });
  await assert.rejects(rw.spin(boss.id, rid(), iso('2026-12-19T00:00:00Z')), (e) => e.code === 'REFERRAL_WHEEL_CLOSED' && e.data.state === 'NOT_STARTED');
  await assert.rejects(rw.spin(boss.id, rid(), iso('2027-01-01T00:00:00Z')), (e) => e.data.state === 'ENDED');
  await refConfig({ enabled: false });
  await assert.rejects(rw.spin(boss.id, rid(), iso('2026-12-25T00:00:00Z')), (e) => e.code === 'REFERRAL_WHEEL_DISABLED');
});

test('16. leaderboard ranks qualified invites, updates automatically, honours size/visibility/period', async () => {
  const a = await mkUser('a@example.com', { name: 'Alpha' }); const b = await mkUser('b@example.com', { name: 'Beta' });
  const c = await mkUser('c@example.com', { name: 'Gamma' }); const banned = await mkUser('ban@example.com', { name: 'Banned', status: 'BANNED' });
  await addRefPrize();
  await refConfig({ enabled: true, requiredInvites: 1000, schedule: { type: 'ALWAYS' }, leaderboard: { enabled: true, size: 2, winnersCount: 3, visibility: 'ALL' } });
  const give = async (u, n, when = new Date()) => { for (let i = 0; i < n; i++) { const f = await mkUser(`inv-${u.name}-${Math.random()}@example.com`); await T.fake.referralInvite.create({ data: { referrerId: u.id, refereeId: f.id, status: 'QUALIFIED', qualifiedAt: when } }); } };
  await give(a, 5, new Date('2026-12-01T10:00:00Z')); await give(b, 3, new Date('2026-12-01T11:00:00Z')); await give(c, 3, new Date('2026-12-01T12:00:00Z')); await give(banned, 99, new Date('2026-12-01T09:00:00Z'));
  let lb = (await rw.status(c.id)).leaderboard;
  assert.deepEqual(lb.entries.map((e) => [e.rank, e.name, e.invites, e.isMe]), [[1, 'Alpha', 5, false], [2, 'Beta', 3, false]], 'size=2, banned excluded, ties by earliest');
  assert.equal(lb.myRank, 3); assert.equal(lb.myInvites, 3);
  await give(c, 3); // new qualified invites arrive -> list refreshes by itself
  lb = (await rw.status(c.id)).leaderboard;
  assert.deepEqual(lb.entries.map((e) => e.name), ['Gamma', 'Alpha']); assert.equal(lb.myRank, 1);
  // visibility for participants only
  await refConfig({ leaderboard: { visibility: 'PARTICIPANTS', size: 10, winnersCount: 3, enabled: true } });
  assert.equal((await rw.status(a.id)).leaderboard.visible, false);
  assert.equal((await rw.status(a.id)).leaderboard.entries.length, 0);
  await T.fake.referralSpin.create({ data: { userId: a.id, prizeId: 'p', prizeLabel: 'x', points: 0n, invitesConsumed: 1, roundKey: 'always', requestId: rid() } });
  assert.equal((await rw.status(a.id)).leaderboard.visible, true);
  // contest period filter
  await refConfig({ leaderboard: { visibility: 'ALL', size: 10, winnersCount: 3, enabled: true, periodStart: '2026-01-01T00:00:00Z', periodEnd: '2026-02-01T00:00:00Z' } });
  assert.equal((await rw.status(a.id)).leaderboard.entries.length, 0, 'invites outside the contest period are not ranked');
  const adm = await call(wa.refLeaderboard, { user: admin });
  assert.equal(adm.status, 200);
});

test('leaderboard shows short public names and no internal ids', async () => {
  assert.equal(rw.publicName('Walid Benali'), 'Walid B.');
  assert.equal(rw.publicName('  Ana   Maria   Lopez '), 'Ana L.');
  assert.equal(rw.publicName('Alpha'), 'Alpha');
  assert.equal(rw.publicName('وليد بن علي'), 'وليد ع.');
  assert.equal(rw.publicName(''), 'User'); assert.equal(rw.publicName(null), 'User');
  assert.equal(rw.publicName('<b>x</b> y'), 'b y.');
  assert.ok(!/[<>]/.test(rw.publicName('<script>alert(1)</script> Z')));
  assert.equal(rw.publicName('A'.repeat(40) + ' Z'), 'A'.repeat(20) + ' Z.');
  const u = await mkUser('full@example.com', { name: 'Fulan Alfulani' }); const v = await mkUser('v@example.com', { name: 'Viewer' });
  await addRefPrize();
  await refConfig({ enabled: true, requiredInvites: 1000, schedule: { type: 'ALWAYS' }, leaderboard: { enabled: true, size: 5, winnersCount: 1, visibility: 'ALL' } });
  const f = await mkUser('f1@example.com'); await T.fake.referralInvite.create({ data: { referrerId: u.id, refereeId: f.id, status: 'QUALIFIED', qualifiedAt: new Date() } });
  const lb = (await rw.status(v.id)).leaderboard;
  assert.equal(lb.entries[0].name, 'Fulan A.'); assert.ok(!('userId' in lb.entries[0]), 'internal id must not be exposed to other users');
  assert.ok(!JSON.stringify(lb).includes('Alfulani') && !JSON.stringify(lb).includes('full@example.com'));
});

test('contest settlement pays rank prizes once, after the end, from the server timer', async () => {
  const a = await mkUser('a@example.com', { name: 'Alpha' }); const b = await mkUser('b@example.com', { name: 'Beta' }); const c = await mkUser('c@example.com', { name: 'Gamma' });
  await addRefPrize();
  const when = new Date('2026-12-10T12:00:00Z');
  const give = async (u, n) => { for (let i = 0; i < n; i++) { const f = await mkUser(`i-${u.name}-${i}@example.com`); await T.fake.referralInvite.create({ data: { referrerId: u.id, refereeId: f.id, status: 'QUALIFIED', qualifiedAt: when } }); } };
  await give(a, 4); await give(b, 2); await give(c, 1);
  await refConfig({
    enabled: true, requiredInvites: 1000, schedule: { type: 'ALWAYS' },
    leaderboard: { enabled: true, size: 10, winnersCount: 2, periodStart: '2026-12-01T00:00:00Z', periodEnd: '2026-12-20T00:00:00Z' },
    rankPrizes: [{ rank: 1, points: 5000, label: 'الأول' }, { rank: 2, points: 2000, label: 'الثاني' }],
  });
  assert.deepEqual(await rw.settleContest(iso('2026-12-19T23:59:00Z')), { settled: 0 }, 'not before the end');
  const first = await rw.settleContest(iso('2026-12-20T00:01:00Z'), async () => {});
  assert.equal(first.settled, 2);
  assert.equal(await balance(a.id), 5000n); assert.equal(await balance(b.id), 2000n); assert.equal(await balance(c.id), 0n);
  const again = await rw.settleContest(iso('2026-12-21T00:00:00Z'));
  assert.equal(again.settled, 0, 'running again (timer / second instance) pays nothing');
  assert.equal(await balance(a.id), 5000n);
  assert.equal(rows('referralContestAward').length, 2);
  const aw = await call(wa.refAwards, { user: admin, query: {} });
  assert.deepEqual(aw.body.items.map((i) => [i.rank, i.points]).sort(), [[1, '5000'], [2, '2000']]);
});

test('server scheduler: opens the round once, notifies once, sweeps, settles (works without any app open)', async () => {
  const boss = await mkUser('boss@example.com');
  await addRefPrize();
  await refConfig({ enabled: true, requiredInvites: 1, schedule: { type: 'DAILY', timeOfDay: '10:00', timezone: 'UTC', windowMinutes: 60 }, leaderboard: { enabled: true, size: 5, winnersCount: 1, periodEnd: '2026-12-02T00:00:00Z' }, rankPrizes: [{ rank: 1, points: 123, label: 'x' }] });
  const f = await mkUser('f@example.com'); await T.fake.referralInvite.create({ data: { referrerId: boss.id, refereeId: f.id, status: 'QUALIFIED', qualifiedAt: new Date('2026-12-01T10:00:00Z') } });
  const at = iso('2026-12-05T10:15:00Z');
  await scheduler.tick(at); await scheduler.tick(at + 30000);
  assert.equal(rows('referralWheelRound').length, 1, 'round row created once (unique round key)');
  assert.equal(T.pushes.filter((p) => p.userId === '*').length, 1, 'one broadcast per round');
  assert.equal(await balance(boss.id), 123n, 'contest prize paid by the timer');
  await scheduler.tick(at + 60000);
  assert.equal(await balance(boss.id), 123n);
});

test('admin API: config round-trip and validation, prizes with chance %, stats, spin log, safe export', async () => {
  const bad = await call(wa.refPutConfig, { user: admin, body: { enabled: true } });
  assert.equal(bad.body.code, 'NO_PRIZES', 'cannot switch the wheel on without an active prize');
  const p1 = await addRefPrize({ label: 'A', points: 100, weight: 30 }); const p2 = await addRefPrize({ label: '=B', points: 0, type: 'GIFT', giftText: 'Phone', weight: 10 });
  const list = await call(wa.refPrizesList, { user: admin });
  assert.deepEqual(list.body.items.map((i) => i.chancePct), [75, 25]);
  const upd = await call(wa.refPrizeUpdate, { user: admin, params: { id: p2.id }, body: { weight: 0 } }); // odds edited by the admin
  assert.equal(upd.status, 200, JSON.stringify(upd.body));
  assert.deepEqual((await call(wa.refPrizesList, { user: admin })).body.items.map((i) => i.chancePct), [100, 0]);
  const saved = await refConfig({ enabled: true, requiredInvites: 100, schedule: { type: 'EVERY_N_DAYS', intervalDays: 3, timeOfDay: '21:00', timezone: 'Africa/Algiers', windowMinutes: 90 }, leaderboard: { enabled: true, size: 20, winnersCount: 3, visibility: 'PARTICIPANTS' }, rankPrizes: [{ rank: 1, points: 5000, label: '1' }, { rank: 2, points: 3000, label: '2' }] });
  const again = await call(wa.refGetConfig, { user: admin });
  assert.equal(again.body.config.requiredInvites, 100); assert.equal(again.body.config.schedule.intervalDays, 3);
  assert.equal(again.body.config.leaderboard.visibility, 'PARTICIPANTS'); assert.equal(again.body.config.rankPrizes.length, 2);
  assert.deepEqual(saved.schedule.type, 'EVERY_N_DAYS');
  assert.equal((await call(wa.refPutConfig, { user: admin, body: { schedule: { type: 'DAILY', timezone: 'Nope/Zone' } } })).status, 400);
  assert.ok(rows('adminLog').some((l) => l.action === 'WHEEL_REFERRAL_CONFIG_UPDATE' && l.actorId === admin.id));
  // persisted in the settings table (database), not in memory only
  rw._resetCacheForTests();
  assert.equal((await rw.getConfig()).requiredInvites, 100);
  assert.ok(rows('appSetting').some((s) => s.key === 'referral_wheel_config'));

  const u = await mkUser('winner@example.com');
  for (let i = 0; i < 2; i++) { const f = await mkUser(`w${i}@example.com`); await T.fake.referralInvite.create({ data: { referrerId: u.id, refereeId: f.id, status: 'QUALIFIED', qualifiedAt: new Date() } }); }
  await refConfig({ requiredInvites: 2, schedule: { type: 'ALWAYS' } });
  await rw.spin(u.id, rid());
  const stats = await call(wa.refStats, { user: admin });
  assert.equal(stats.body.participants, 1); assert.equal(stats.body.totalSpins, 1); assert.equal(stats.body.invites.QUALIFIED, 2);
  assert.equal(stats.body.perUser[0].invitesConsumed, 2);
  const spins = await call(wa.refSpins, { user: admin, query: {} });
  assert.equal(spins.body.total, 1); assert.equal(spins.body.items[0].invitesConsumed, 2);
  assert.equal(spins.body.items[0].email, 'winner@example.com'); assert.equal(spins.body.items[0].prize, 'A');
  assert.equal((await call(wa.refSpins, { user: admin, query: { q: 'winner' } })).body.total, 1);
  assert.equal((await call(wa.refSpins, { user: admin, query: { q: 'zzz' } })).body.total, 0);
  const ov = await call(wa.overview, { user: admin });
  assert.equal(ov.body.referral.totalSpins, 1); assert.equal(ov.body.referral.enabled, true);
  assert.equal(typeof ov.body.referral.label, 'string'); assert.ok('nextOpenAt' in ov.body.referral && 'closesAt' in ov.body.referral && ov.body.referral.requiredInvites >= 1, 'the overview tells the admin when the referral wheel opens next');
  assert.ok('startsAt' in ov.body.main && 'endsAt' in ov.body.main);
  const csv = await call(wa.refExport, { user: admin, query: {} });
  assert.ok(csv.body.startsWith('﻿id,userId'));
  const del = await call(wa.refPrizeDelete, { user: admin, params: { id: p1.id } });
  assert.equal(del.body.softDeleted, true, 'a prize that was already won is deactivated, not deleted');
  const invites = await call(wa.refInvites, { user: admin, query: { status: 'QUALIFIED' } });
  assert.equal(invites.body.total, 2);
  assert.equal(invites.body.items[0].referrer.email, 'winner@example.com'); assert.match(invites.body.items[0].referee.email, /^w\d@example\.com$/);
  assert.equal(invites.body.items[0].referee.emailVerified, true);
});

test('main wheel prize weight: the same 0..100000 range on create and update (no silent clamp that would make the shown chance wrong)', async () => {
  const mk = (body) => call(adminCtrl.createWheelPrize, { user: admin, body: { label: 'P', points: 10, ...body } });
  const big = await mk({ weight: 5000 });
  assert.equal(big.status, 200); assert.equal(big.body.prize.weight, 5000, 'stored as typed, not clamped to 1000');
  assert.equal((await mk({ weight: 0 })).body.prize.weight, 0, 'a zero-weight prize is allowed (it can never be drawn)');
  assert.equal((await mk({})).body.prize.weight, 10, 'no weight typed -> the documented default');
  for (const w of [100001, -1]) assert.equal((await mk({ weight: w })).status, 400, 'weight ' + w + ' is refused');
  const upd = await call(adminCtrl.updateWheelPrize, { user: admin, params: { id: big.body.prize.id }, body: { weight: 100001 } });
  assert.equal(upd.status, 400);
});
