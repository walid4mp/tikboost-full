const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../src/services/wheelEngine');

const iso = (s) => Date.parse(s);

test('chancePcts normalises weights and ignores zero/invalid weights', () => {
  const p = [{ weight: 50 }, { weight: 30 }, { weight: 20 }, { weight: 0 }, { weight: -5 }];
  assert.deepEqual(E.chancePcts(p), [50, 30, 20, 0, 0]);
  assert.deepEqual(E.chancePcts([{ weight: 0 }]), [0]);
});

test('pickWeighted follows the configured odds (statistical, CSPRNG)', () => {
  const prizes = [{ id: 'a', weight: 70 }, { id: 'b', weight: 25 }, { id: 'c', weight: 5 }, { id: 'z', weight: 0 }];
  const N = 40000; const hits = { a: 0, b: 0, c: 0, z: 0 };
  for (let i = 0; i < N; i++) hits[E.pickWeighted(prizes).id]++;
  assert.equal(hits.z, 0, 'zero-weight prize must never win');
  assert.ok(Math.abs(hits.a / N - 0.70) < 0.02, `a=${hits.a / N}`);
  assert.ok(Math.abs(hits.b / N - 0.25) < 0.02, `b=${hits.b / N}`);
  assert.ok(Math.abs(hits.c / N - 0.05) < 0.01, `c=${hits.c / N}`);
});

test('pickWeighted boundaries are exact with an injected RNG', () => {
  const prizes = [{ id: 'a', weight: 1 }, { id: 'b', weight: 2 }];
  assert.equal(E.pickWeighted(prizes, () => 0).id, 'a');
  assert.equal(E.pickWeighted(prizes, () => 1).id, 'b');
  assert.equal(E.pickWeighted(prizes, () => 2).id, 'b');
  assert.equal(E.pickWeighted([{ weight: 0 }]), null);
  assert.equal(E.pickWeighted([]), null);
});

test('invite accounting reproduces the example from the spec (250/100/200 -> 50)', () => {
  const r = E.inviteAccounting({ qualified: 250, consumed: 200, required: 100 });
  assert.equal(r.totalInvites, 250);
  assert.equal(r.consumedInvites, 200);
  assert.equal(r.availableInvites, 50);
  assert.equal(r.canSpin, false);
  assert.equal(r.progressPct, 50);
});

test('reaching the threshold, spinning, and counter returning to 0 while history stays', () => {
  let q = 100; let consumed = 0;
  let a = E.inviteAccounting({ qualified: q, consumed, required: 100 });
  assert.equal(a.canSpin, true);
  consumed += 100; // a spin consumes `required`
  a = E.inviteAccounting({ qualified: q, consumed, required: 100 });
  assert.equal(a.availableInvites, 0);
  assert.equal(a.totalInvites, 100, 'historical total is preserved');
  assert.equal(a.canSpin, false);
  q += 100; // collects 100 more
  a = E.inviteAccounting({ qualified: q, consumed, required: 100 });
  assert.equal(a.availableInvites, 100);
  assert.equal(a.totalInvites, 200);
});

test('zonedToUtc handles fixed and DST zones', () => {
  assert.equal(new Date(E.zonedToUtc(2026, 12, 3, 20, 0, 'Africa/Algiers')).toISOString(), '2026-12-03T19:00:00.000Z');
  assert.equal(new Date(E.zonedToUtc(2026, 7, 1, 20, 0, 'Europe/Paris')).toISOString(), '2026-07-01T18:00:00.000Z');
  assert.equal(new Date(E.zonedToUtc(2026, 12, 1, 20, 0, 'Europe/Paris')).toISOString(), '2026-12-01T19:00:00.000Z');
  assert.equal(new Date(E.zonedToUtc(2026, 5, 5, 8, 30, 'UTC')).toISOString(), '2026-05-05T08:30:00.000Z');
});

const weekly = {
  enabled: true, startsAt: null, endsAt: null,
  schedule: { type: 'WEEKLY', weekday: 4, timeOfDay: '20:00', timezone: 'Africa/Algiers', windowMinutes: 60 },
};

test('WEEKLY (every Thursday 20:00 Algiers): open inside the window, closed after, next in 7 days', () => {
  const open = E.scheduleState(weekly, iso('2026-12-03T19:30:00Z')); // Thursday 20:30 local
  assert.equal(open.state, 'OPEN'); assert.equal(open.isOpen, true);
  assert.equal(new Date(open.opensAt).toISOString(), '2026-12-03T19:00:00.000Z');
  assert.equal(new Date(open.closesAt).toISOString(), '2026-12-03T20:00:00.000Z');
  assert.equal(open.roundKey, '2026-12-03T19:00:00.000Z');
  const closed = E.scheduleState(weekly, iso('2026-12-03T20:30:00Z'));
  assert.equal(closed.state, 'CLOSED'); assert.equal(closed.isOpen, false);
  assert.equal(new Date(closed.nextOpenAt).toISOString(), '2026-12-10T19:00:00.000Z');
  const before = E.scheduleState(weekly, iso('2026-12-03T18:59:59Z'));
  assert.equal(before.isOpen, false);
  assert.equal(new Date(before.nextOpenAt).toISOString(), '2026-12-03T19:00:00.000Z');
});

test('DAILY and EVERY_N_DAYS (every 3 days from an anchor)', () => {
  const daily = { enabled: true, schedule: { type: 'DAILY', timeOfDay: '12:00', timezone: 'UTC', windowMinutes: 30 } };
  assert.equal(E.scheduleState(daily, iso('2026-12-05T12:10:00Z')).isOpen, true);
  assert.equal(E.scheduleState(daily, iso('2026-12-05T12:40:00Z')).isOpen, false);
  assert.equal(new Date(E.scheduleState(daily, iso('2026-12-05T12:40:00Z')).nextOpenAt).toISOString(), '2026-12-06T12:00:00.000Z');

  const every3 = { enabled: true, schedule: { type: 'EVERY_N_DAYS', intervalDays: 3, timeOfDay: '09:00', timezone: 'UTC', windowMinutes: 60, anchorAt: '2026-12-01T00:00:00Z' } };
  assert.equal(E.scheduleState(every3, iso('2026-12-01T09:30:00Z')).isOpen, true);
  assert.equal(E.scheduleState(every3, iso('2026-12-02T09:30:00Z')).isOpen, false);
  assert.equal(E.scheduleState(every3, iso('2026-12-03T09:30:00Z')).isOpen, false);
  assert.equal(E.scheduleState(every3, iso('2026-12-04T09:30:00Z')).isOpen, true);
  assert.equal(new Date(E.scheduleState(every3, iso('2026-12-04T10:30:00Z')).nextOpenAt).toISOString(), '2026-12-07T09:00:00.000Z');
});

test('CUSTOM schedule uses the admin-specified instants', () => {
  const cfg = { enabled: true, schedule: { type: 'CUSTOM', customTimes: ['2026-12-10T10:00:00Z', '2026-12-20T10:00:00Z'], windowMinutes: 120 } };
  assert.equal(E.scheduleState(cfg, iso('2026-12-10T11:00:00Z')).isOpen, true);
  assert.equal(E.scheduleState(cfg, iso('2026-12-10T12:30:00Z')).isOpen, false);
  assert.equal(new Date(E.scheduleState(cfg, iso('2026-12-10T12:30:00Z')).nextOpenAt).toISOString(), '2026-12-20T10:00:00.000Z');
});

test('start/end of the contest and disabled flag are enforced', () => {
  const cfg = { enabled: true, startsAt: '2026-12-10T00:00:00Z', endsAt: '2026-12-20T00:00:00Z', schedule: { type: 'ALWAYS' } };
  const early = E.scheduleState(cfg, iso('2026-12-09T23:59:59Z'));
  assert.equal(early.state, 'NOT_STARTED'); assert.equal(early.isOpen, false);
  assert.equal(new Date(early.nextOpenAt).toISOString(), '2026-12-10T00:00:00.000Z');
  assert.equal(E.scheduleState(cfg, iso('2026-12-10T00:00:00Z')).isOpen, true);
  assert.equal(E.scheduleState(cfg, iso('2026-12-19T23:59:59Z')).isOpen, true);
  assert.equal(E.scheduleState(cfg, iso('2026-12-20T00:00:00Z')).state, 'ENDED');
  assert.equal(E.scheduleState({ ...cfg, enabled: false }, iso('2026-12-15T00:00:00Z')).state, 'DISABLED');
  // a round that would start after endsAt never opens
  const w = { ...weekly, endsAt: '2026-12-05T00:00:00Z' };
  assert.equal(E.scheduleState(w, iso('2026-12-04T00:00:00Z')).state, 'CLOSED');
  assert.equal(E.scheduleState(w, iso('2026-12-04T00:00:00Z')).nextOpenAt, null);
  assert.equal(E.scheduleState({ ...weekly, endsAt: '2026-12-03T10:00:00Z' }, iso('2026-12-03T11:00:00Z')).state, 'ENDED');
});

test('window is clipped by endsAt', () => {
  const cfg = { ...weekly, endsAt: '2026-12-03T19:20:00Z' };
  const s = E.scheduleState(cfg, iso('2026-12-03T19:10:00Z'));
  assert.equal(s.isOpen, true);
  assert.equal(new Date(s.closesAt).toISOString(), '2026-12-03T19:20:00.000Z');
});

test('normalizeReferralConfig validates and normalises', () => {
  const c = E.normalizeReferralConfig({ enabled: true, requiredInvites: '100', schedule: { type: 'WEEKLY', weekday: 4, timeOfDay: '20:00', timezone: 'Africa/Algiers' }, rankPrizes: [{ rank: 1, points: 5000 }] });
  assert.equal(c.requiredInvites, 100); assert.equal(c.schedule.weekday, 4); assert.equal(c.rankPrizes[0].points, '5000');
  assert.equal(c.eligibility.blockSameDevice, true);
  assert.throws(() => E.normalizeReferralConfig({ schedule: { type: 'DAILY', timezone: 'Mars/Base' } }), /المنطقة الزمنية/);
  assert.throws(() => E.normalizeReferralConfig({ startsAt: '2026-12-10', endsAt: '2026-12-01' }), /بعد بدايتها/);
  assert.throws(() => E.normalizeReferralConfig({ schedule: { type: 'CUSTOM' } }), /موعداً مخصصاً/);
  assert.throws(() => E.normalizeReferralConfig({ rankPrizes: [{ rank: 1 }, { rank: 1 }] }), /مكرر/);
  assert.throws(() => E.normalizeReferralConfig({ startsAt: 'not a date' }), /تاريخ غير صالح/);
});
