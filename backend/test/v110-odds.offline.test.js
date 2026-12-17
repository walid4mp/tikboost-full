/** TIKBOZ v1.10 — published odds (offline): the real draw follows the published numbers; in-app-only gifts. */
const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../src/services/wheelEngine');

test('the CSPRNG draw (200k spins) lands on each prize at the published chance (±0.5 point)', () => {
  const pool = [{ id: 'a', weight: 5000 }, { id: 'b', weight: 2500 }, { id: 'c', weight: 1500 }, { id: 'd', weight: 900 }, { id: 'e', weight: 100 }];
  const published = Object.fromEntries(pool.map((p, i) => [p.id, E.chancePcts(pool)[i]]));
  const n = 200000; const hits = {};
  for (let i = 0; i < n; i += 1) { const p = E.pickWeighted(pool); hits[p.id] = (hits[p.id] || 0) + 1; }
  for (const p of pool) assert.ok(Math.abs((hits[p.id] / n) * 100 - published[p.id]) < 0.5, `${p.id}: ${(hits[p.id] / n) * 100} vs ${published[p.id]}`);
});

test('VIP state only changes WHICH prizes are available, never the weight of a prize both groups can win', () => {
  const now = Date.now();
  const prizes = [{ id: 'a', weight: 50, audience: 'ALL' }, { id: 'v', weight: 30, audience: 'VIP' }, { id: 'n', weight: 20, audience: 'NON_VIP' }];
  const pool = (isVip) => prizes.filter((p) => E.prizeUnavailableReason(p, { nowMs: now, isVip, userId: 'u', userWins: 0 }) === null).map((p) => p.id);
  assert.deepEqual(pool(false), ['a', 'n']);
  assert.deepEqual(pool(true), ['a', 'v']);
});

test('custom gifts: cash, money amounts, gift cards and crypto are detected; in-app wording is not', () => {
  for (const t of ['10$', '€5 bonus', 'PayPal 5', 'بطاقة هدايا', 'كاش', 'جائزة 20 دولار', 'USDT', 'Google Play card', 'رصيد هاتف']) assert.ok(E.cashLikePrizeTerm(t), t);
  for (const t of ['100 نقطة', 'إطار ذهبي لصورتك', 'شارة VIP', 'ترقية الحساب', 'كمال', 'سحب عادل', 'Golden frame', null, '']) assert.equal(E.cashLikePrizeTerm(t), null, String(t));
});

test('maintenance never hides the published odds', () => {
  const { ALWAYS_OPEN } = require('../src/services/maintenance.service');
  assert.ok(ALWAYS_OPEN.some((re) => re.test('/api/odds')));
  assert.ok(ALWAYS_OPEN.some((re) => re.test('/api/odds/me')));
});

test('the chest table uses the chest weights', () => {
  const { chestTable } = require('../src/services/odds.service');
  const t = chestTable({ enabled: true, rewards: [{ type: 'points', points: 50, weight: 3, enabled: true }, { type: 'extra_spin', extraSpins: 1, weight: 1, enabled: true }, { type: 'points', points: 9, weight: 5, enabled: false }] });
  assert.deepEqual(t.rows.map((r) => [r.label, r.chancePct]), [['50 نقطة', 75], ['1 محاولة دوران إضافية', 25]]);
});
