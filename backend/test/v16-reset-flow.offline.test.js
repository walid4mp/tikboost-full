/**
 * TIKBOZ v1.6 — forgot / reset password flow (real controllers, in-memory Prisma, recording mailer).
 * Proves: generic answer for unknown e-mails, same cool-down for every address, honest errors when the mail
 * cannot be sent, single-use code, attempt limit, expiry, old code invalidated, sessions revoked.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const T = require('./helpers/offline');
const { call } = require('./helpers/http');
const auth = require('../src/controllers/auth.controller');

const rows = (m) => T.fake._state()[m];
let n = 0;
async function makeUser(email) {
  const bcrypt = require('bcrypt');
  n += 1;
  return T.fake.user.create({ data: { email, name: 'U', password: await bcrypt.hash('OldPassw0rd!', 4), referralCode: `R${n}${Date.now()}`, emailVerified: true, deviceId: `dev-${n}-${Date.now()}`.padEnd(40, 'x') } });
}
const forgot = (email) => call(auth.forgotPassword, { body: { email } });
const reset = (email, code, pw = 'NewPassw0rd!') => call(auth.resetPassword, { body: { email, code, newPassword: pw, confirmPassword: pw } });

test.beforeEach(() => { T.reset(); delete T.mail.providerStatus; });

test('1. unknown e-mail: same generic answer, nothing sent', async () => {
  const r = await forgot(`nobody${Date.now()}@example.com`);
  assert.equal(r.status, 200);
  assert.equal(r.body.success, true);
  assert.equal(T.outbox.length, 0);
});

test('2. known e-mail: a 6-digit code is e-mailed (10–15 min), the response never contains it', async () => {
  const email = `a${Date.now()}@example.com`;
  await makeUser(email);
  const r = await forgot(email);
  assert.equal(r.status, 200);
  const code = T.lastCode('reset', email);
  assert.match(code, /^\d{6}$/);
  assert.ok(!JSON.stringify(r.body).includes(code));
  const ttl = T.outbox[T.outbox.length - 1].ttl;
  assert.ok(ttl >= 10 && ttl <= 15, `ttl ${ttl}`);
});

test('3. cool-down is the same for known and unknown addresses (no enumeration)', async () => {
  const known = `k${Date.now()}@example.com`;
  await makeUser(known);
  const unknown = `u${Date.now()}@example.com`;
  assert.equal((await forgot(known)).status, 200);
  assert.equal((await forgot(unknown)).status, 200);
  const k2 = await forgot(known); const u2 = await forgot(unknown);
  assert.equal(k2.status, 429); assert.equal(u2.status, 429);
  assert.equal(k2.body.code, 'RESET_COOLDOWN'); assert.equal(u2.body.code, 'RESET_COOLDOWN');
});

test('4. e-mail service not ready -> 503 for everybody (no fake success)', async () => {
  T.mail.providerStatus = () => ({ ready: false });
  const r = await forgot(`x${Date.now()}@example.com`);
  assert.equal(r.status, 503);
  assert.equal(r.body.code, 'EMAIL_UNAVAILABLE');
});

test('5. provider rejects the stored address -> 422 EMAIL_UNDELIVERABLE (not a fake success); provider down -> 503', async () => {
  const email = `bad${Date.now()}@example.com`;
  await makeUser(email);
  const orig = T.mail.sendPasswordResetCode;
  T.mail.sendPasswordResetCode = async () => { throw Object.assign(new Error('rejected'), { emailErrorCode: 'INVALID_RECIPIENT' }); };
  try {
    const r = await forgot(email);
    assert.equal(r.status, 422);
    assert.equal(r.body.code, 'EMAIL_UNDELIVERABLE');
    T.mail.sendPasswordResetCode = async () => { throw Object.assign(new Error('down'), { emailErrorCode: 'PROVIDER_UNAVAILABLE' }); };
    const r2 = await forgot(email); // the failed attempt released the cool-down: retry is allowed at once
    assert.equal(r2.status, 503);
    assert.equal(r2.body.code, 'EMAIL_SEND_FAILED');
  } finally { T.mail.sendPasswordResetCode = orig; }
});

test('6. correct code resets the password, revokes every session, and cannot be used twice', async () => {
  const email = `ok${Date.now()}@example.com`;
  const u = await makeUser(email);
  await T.fake.refreshToken.create({ data: { userId: u.id, token: `rt-${u.id}`, expiresAt: new Date(Date.now() + 86400000) } });
  await forgot(email);
  const code = T.lastCode('reset', email);
  const r = await reset(email, code);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const after = rows('user').find((x) => x.id === u.id);
  assert.equal(after.sessionVersion, 1, 'access tokens die at once');
  assert.ok(rows('refreshToken').filter((t) => t.userId === u.id).every((t) => t.revoked), 'refresh tokens revoked');
  const again = await reset(email, code, 'Another1!');
  assert.equal(again.status, 400, 'single use');
});

test('7. wrong code: attempts counted, locked after 5, then even the right code is refused', async () => {
  const email = `w${Date.now()}@example.com`;
  await makeUser(email);
  await forgot(email);
  const code = T.lastCode('reset', email);
  const wrong = code === '000000' ? '111111' : '000000';
  for (let i = 1; i <= 4; i += 1) {
    const r = await reset(email, wrong); // eslint-disable-line no-await-in-loop
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'RESET_CODE_INVALID');
  }
  const fifth = await reset(email, wrong);
  assert.equal(fifth.status, 429);
  assert.equal(fifth.body.code, 'RESET_LOCKED');
  assert.notEqual((await reset(email, code)).status, 200, 'locked request cannot be used');
});

test('8. an expired code is refused', async () => {
  const email = `e${Date.now()}@example.com`;
  await makeUser(email);
  await forgot(email);
  const first = T.lastCode('reset', email);
  rows('passwordResetToken').forEach((t) => { t.expiresAt = new Date(Date.now() - 1000); });
  const r = await reset(email, first);
  assert.equal(r.status, 400, 'expired');
  assert.equal(r.body.code, 'RESET_TOKEN_INVALID');
});

test('9. a second request replaces the first code (old code refused, new code accepted)', async () => {
  const email = `two${Date.now()}@example.com`;
  await makeUser(email);
  await forgot(email);
  const first = T.lastCode('reset', email);
  // simulate 61 s later: the per-address cool-down is time based
  const realNow = Date.now;
  Date.now = () => realNow() + 61000;
  try {
    assert.equal((await forgot(email)).status, 200);
  } finally { Date.now = realNow; }
  const second = T.lastCode('reset', email);
  assert.notEqual(first, second);
  if (first !== second) assert.equal((await reset(email, first)).status, 400, 'old code invalidated');
  assert.equal((await reset(email, second)).status, 200, 'new code works');
});
