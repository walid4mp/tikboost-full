/**
 * Offline end-to-end tests of the account lifecycle (signup -> OTP -> bonus -> login -> reset/change password
 * -> permanent deletion). They run the REAL controllers/services against an in-memory Prisma stand-in
 * (see test/helpers) and a recording mailer. They do NOT contact Brevo or PostgreSQL.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const T = require('./helpers/offline');
const { call } = require('./helpers/http');

const auth = require('../src/controllers/auth.controller');
const userCtrl = require('../src/controllers/user.controller');
const { authRequired } = require('../src/middleware/auth');

const DEV = (n) => `device-${String(n).padStart(2, '0')}-`.padEnd(40, 'x');
const signupBody = (over = {}) => ({ email: 'ali@example.com', password: 'Passw0rd!', name: 'Ali', deviceId: DEV(1), ...over });
const rows = (m) => T.fake._state()[m];
const userByEmail = (e) => rows('user').find((u) => u.email === e);

test.beforeEach(() => T.reset());

async function registerAndVerify(over = {}, dev = DEV(1)) {
  const b = signupBody(over);
  const s = await call(auth.signup, { body: b });
  assert.equal(s.status, 201, JSON.stringify(s.body));
  const code = T.lastCode('verify', b.email.toLowerCase());
  const v = await call(auth.verifyEmail, { body: { email: b.email, code, deviceId: dev } });
  assert.equal(v.status, 200, JSON.stringify(v.body));
  return { b, v };
}

test('1-3. signup creates an UNVERIFIED account: no tokens, no bonus, code e-mailed (not stored in clear)', async () => {
  const r = await call(auth.signup, { body: signupBody() });
  assert.equal(r.status, 201);
  assert.equal(r.body.needsVerification, true);
  assert.equal(r.body.accessToken, undefined, 'no session before verification');
  assert.equal(r.body.resendAfterSeconds, 60);
  const u = userByEmail('ali@example.com');
  assert.equal(u.emailVerified, false);
  assert.equal(u.points, 0n, 'no welcome bonus before verification');
  assert.equal(rows('pointLog').length, 0);
  const code = T.lastCode('verify', 'ali@example.com');
  assert.match(code, /^\d{6}$/);
  const otp = rows('emailOtp')[0];
  assert.ok(!JSON.stringify(otp).includes(code), 'OTP is stored only as an HMAC');
  assert.equal(otp.codeHash.length, 64);
});

test('app versions without the code screen are asked to update BEFORE anything is created or e-mailed', async () => {
  const before = rows('user').length; const mails = T.outbox.length;
  const old = await call([auth.requireEmailOtpClient, auth.signup], { body: signupBody() });
  assert.equal(old.status, 426); assert.equal(old.body.code, 'APP_UPDATE_REQUIRED'); assert.match(old.body.message, /حدّث تطبيق TIKBOZ/);
  assert.equal(rows('user').length, before, 'no account created'); assert.equal(T.outbox.length, mails, 'no e-mail sent');
  for (const body of [signupBody({ clientFeatures: ['email-otp'] }), signupBody({ email: 'b@example.com', deviceId: DEV(2), clientFeatures: 'push,email-otp' })]) {
    const ok = await call([auth.requireEmailOtpClient, auth.signup], { body });
    assert.equal(ok.status, 201, JSON.stringify(ok.body)); assert.equal(ok.body.needsVerification, true);
  }
  assert.equal(auth.clientSupportsEmailOtp({ body: {}, headers: { 'x-tikboz-features': 'email-otp' } }), true, 'the header works too');
  assert.equal(auth.clientSupportsEmailOtp({ body: { clientFeatures: 'email' }, headers: {} }), false);
  // the guard is the first handler of both signup routes (source check: express itself is not loaded in offline tests)
  const src = require('fs').readFileSync(require('path').join(__dirname, '../src/routes/auth.routes.js'), 'utf8');
  for (const p of ['/signup', '/register']) assert.match(src, new RegExp("r\\.post\\('" + p + "', ctrl\\.requireEmailOtpClient, "), p);
});

test('login is refused until the e-mail is verified (and sends a fresh code)', async () => {
  await call(auth.signup, { body: signupBody() });
  T.outbox.length = 0;
  const r = await call(auth.login, { body: { email: 'ali@example.com', password: 'Passw0rd!', deviceId: DEV(1) } });
  assert.equal(r.status, 403);
  assert.equal(r.body.code, 'EMAIL_NOT_VERIFIED');
  assert.equal(r.body.data.email, 'ali@example.com');
  const wrong = await call(auth.login, { body: { email: 'ali@example.com', password: 'bad-password', deviceId: DEV(1) } });
  assert.equal(wrong.status, 401, 'wrong password still reports invalid credentials');
});

test('wrong / expired / locked codes and the single-use rule', async () => {
  await call(auth.signup, { body: signupBody() });
  const good = T.lastCode('verify', 'ali@example.com');
  const bad = good === '000000' ? '111111' : '000000';
  let r = await call(auth.verifyEmail, { body: { email: 'ali@example.com', code: bad, deviceId: DEV(1) } });
  assert.equal(r.body.code, 'CODE_INVALID');
  for (let i = 0; i < 3; i++) await call(auth.verifyEmail, { body: { email: 'ali@example.com', code: bad, deviceId: DEV(1) } });
  r = await call(auth.verifyEmail, { body: { email: 'ali@example.com', code: bad, deviceId: DEV(1) } });
  assert.equal(r.body.code, 'CODE_LOCKED', '5th wrong attempt locks the code');
  r = await call(auth.verifyEmail, { body: { email: 'ali@example.com', code: good, deviceId: DEV(1) } });
  assert.equal(r.body.code, 'CODE_LOCKED', 'even the right code is refused once locked');
  assert.equal(userByEmail('ali@example.com').emailVerified, false);

  // expiry
  T.reset();
  await call(auth.signup, { body: signupBody() });
  const c2 = T.lastCode('verify', 'ali@example.com');
  rows('emailOtp')[0].expiresAt = new Date(Date.now() - 1000);
  r = await call(auth.verifyEmail, { body: { email: 'ali@example.com', code: c2, deviceId: DEV(1) } });
  assert.equal(r.body.code, 'CODE_EXPIRED');
});

test('4. resend: 60 s cool-down, 5 per hour, new code supersedes the old one', async () => {
  await call(auth.signup, { body: signupBody() });
  const first = T.lastCode('verify', 'ali@example.com');
  let r = await call(auth.resendVerification, { body: { email: 'ali@example.com' } });
  assert.equal(r.status, 429); assert.equal(r.body.code, 'RESEND_COOLDOWN'); assert.ok(r.body.data.retryAfterSeconds > 0);

  rows('emailOtp').forEach((o) => { o.createdAt = new Date(Date.now() - 120000); });
  r = await call(auth.resendVerification, { body: { email: 'ali@example.com' } });
  assert.equal(r.status, 200);
  const second = T.lastCode('verify', 'ali@example.com');
  if (second !== first) {
    const old = await call(auth.verifyEmail, { body: { email: 'ali@example.com', code: first, deviceId: DEV(1) } });
    assert.equal(old.status, 400, 'the superseded code no longer works');
  }
  // hourly cap: 5 sends already within the hour after we backdate each by 2 minutes
  for (let i = 0; i < 3; i++) { rows('emailOtp').forEach((o) => { o.createdAt = new Date(Date.now() - 120000); }); await call(auth.resendVerification, { body: { email: 'ali@example.com' } }); }
  rows('emailOtp').forEach((o) => { o.createdAt = new Date(Date.now() - 120000); });
  r = await call(auth.resendVerification, { body: { email: 'ali@example.com' } });
  assert.equal(r.body.code, 'RESEND_LIMIT');
  // unknown e-mail: generic answer, nothing sent
  const n = T.outbox.length;
  r = await call(auth.resendVerification, { body: { email: 'nobody@example.com' } });
  assert.equal(r.status, 200); assert.equal(T.outbox.length, n);
});

test('mail provider failure: signup reports 503 but the account can retry immediately', async () => {
  T.mail.failNext = true;
  let r = await call(auth.signup, { body: signupBody() });
  assert.equal(r.status, 503); assert.equal(r.body.code, 'EMAIL_SEND_FAILED');
  r = await call(auth.resendVerification, { body: { email: 'ali@example.com' } });
  assert.equal(r.status, 200, 'the failed code did not consume the cool-down');
  assert.ok(T.lastCode('verify', 'ali@example.com'));
});

test('3-4. verification activates the account, logs in, and grants the welcome bonus exactly ONCE', async () => {
  const { v } = await registerAndVerify();
  assert.ok(v.body.accessToken && v.body.refreshToken);
  assert.equal(v.body.welcomeBonus, '5000');
  const u = userByEmail('ali@example.com');
  assert.equal(u.emailVerified, true); assert.equal(u.points, 5000n); assert.equal(u.deviceId, DEV(1));
  assert.equal(rows('pointLog').filter((p) => p.reason === 'SIGNUP_BONUS').length, 1);
  const again = await call(auth.verifyEmail, { body: { email: 'ali@example.com', code: '123456', deviceId: DEV(1) } });
  assert.equal(again.status, 409); assert.equal(again.body.code, 'ALREADY_VERIFIED');
  assert.equal(userByEmail('ali@example.com').points, 5000n, 'bonus not repeated');
  const login = await call(auth.login, { body: { email: 'ali@example.com', password: 'Passw0rd!', deviceId: DEV(1) } });
  assert.equal(login.status, 200); assert.ok(login.body.accessToken);
});

test('concurrent verification with the same code pays the bonus once', async () => {
  await call(auth.signup, { body: signupBody() });
  const code = T.lastCode('verify', 'ali@example.com');
  const results = await Promise.all([1, 2, 3].map(() => call(auth.verifyEmail, { body: { email: 'ali@example.com', code, deviceId: DEV(1) } })));
  assert.equal(results.filter((r) => r.status === 200).length, 1);
  assert.equal(userByEmail('ali@example.com').points, 5000n);
  assert.equal(rows('pointLog').filter((p) => p.reason === 'SIGNUP_BONUS').length, 1);
});

test('one welcome bonus per install; abandoned unverified signups never lock a device', async () => {
  // abandoned signup on device 1 (never verified) must not block another signup on the same device
  await call(auth.signup, { body: signupBody({ email: 'typo@example.com' }) });
  const ok = await call(auth.signup, { body: signupBody({ email: 'real@example.com' }) });
  assert.equal(ok.status, 201);
  await call(auth.verifyEmail, { body: { email: 'real@example.com', code: T.lastCode('verify', 'real@example.com'), deviceId: DEV(1) } });
  // now the device belongs to a verified account: a new signup is refused
  const blocked = await call(auth.signup, { body: signupBody({ email: 'third@example.com' }) });
  assert.equal(blocked.status, 409); assert.equal(blocked.body.code, 'WELCOME_BONUS_ALREADY_CLAIMED');
  // an already-registered verified e-mail cannot be registered again
  const dupe = await call(auth.signup, { body: signupBody({ email: 'real@example.com', deviceId: DEV(9) }) });
  assert.equal(dupe.body.code, 'EMAIL_USED');
});

test('re-signing up with an unverified e-mail never overwrites its password', async () => {
  await call(auth.signup, { body: signupBody() });
  const hash = userByEmail('ali@example.com').password;
  rows('emailOtp').forEach((o) => { o.createdAt = new Date(Date.now() - 120000); });
  const r = await call(auth.signup, { body: signupBody({ password: 'Attacker-pass-1' }) });
  assert.equal(r.status, 201);
  assert.equal(userByEmail('ali@example.com').password, hash);
});

test('5. forgot password e-mails a code; 6. reset works once and kills every session', async () => {
  const { v } = await registerAndVerify();
  const oldToken = v.body.accessToken;
  const f = await call(auth.forgotPassword, { body: { email: 'ali@example.com' } });
  assert.equal(f.status, 200);
  const code = T.lastCode('reset', 'ali@example.com');
  assert.match(code, /^\d{6}$/);
  const unknown = await call(auth.forgotPassword, { body: { email: 'ghost@example.com' } });
  assert.deepEqual(unknown.body.message, f.body.message, 'same answer for unknown e-mails');

  const bad = await call(auth.resetPassword, { body: { email: 'ali@example.com', code: code === '000000' ? '111111' : '000000', newPassword: 'NewPassw0rd!' } });
  assert.equal(bad.status, 400);
  const ok = await call(auth.resetPassword, { body: { email: 'ali@example.com', code, newPassword: 'NewPassw0rd!' } });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  const reuse = await call(auth.resetPassword, { body: { email: 'ali@example.com', code, newPassword: 'Another1234!' } });
  assert.equal(reuse.status, 400, 'code is single-use');
  assert.equal((await call(auth.login, { body: { email: 'ali@example.com', password: 'Passw0rd!', deviceId: DEV(1) } })).status, 401);
  assert.equal((await call(auth.login, { body: { email: 'ali@example.com', password: 'NewPassw0rd!', deviceId: DEV(1) } })).status, 200);
  const stale = await call([authRequired, (_q, res) => res.json({ ok: true })], { token: oldToken });
  assert.equal(stale.status, 401); assert.equal(stale.body.code, 'SESSION_REVOKED');
});

test('6. change password: verifies the current one, revokes ALL sessions (refresh + access tokens)', async () => {
  const { v } = await registerAndVerify();
  const other = await call(auth.login, { body: { email: 'ali@example.com', password: 'Passw0rd!', deviceId: DEV(1) } }); // 2nd device/session
  const u = userByEmail('ali@example.com');
  const ctx = (body) => ({ body, user: u, token: v.body.accessToken });
  assert.equal((await call(userCtrl.changePassword, ctx({ currentPassword: 'wrong-one', newPassword: 'NewPassw0rd!' }))).body.code, 'PASSWORD_WRONG');
  assert.equal((await call(userCtrl.changePassword, ctx({ currentPassword: 'Passw0rd!', newPassword: 'Passw0rd!' }))).body.code, 'PASSWORD_SAME');
  const r = await call(userCtrl.changePassword, ctx({ currentPassword: 'Passw0rd!', newPassword: 'NewPassw0rd!' }));
  assert.equal(r.status, 200); assert.equal(r.body.sessionsRevoked, true);
  assert.ok(rows('refreshToken').length >= 2 && rows('refreshToken').every((t) => t.revoked), 'all refresh tokens revoked');
  for (const tok of [v.body.accessToken, other.body.accessToken]) {
    const s = await call([authRequired, (_q, res) => res.json({ ok: true })], { token: tok });
    assert.equal(s.body.code, 'SESSION_REVOKED');
  }
  const refreshed = await call(auth.refresh, { body: { refreshToken: other.body.refreshToken } });
  assert.equal(refreshed.status, 401);
  assert.equal((await call(auth.login, { body: { email: 'ali@example.com', password: 'NewPassw0rd!', deviceId: DEV(1) } })).status, 200);
});

test('7. delete account: OTP + password, anonymises, frees the e-mail, keeps the ledger, kills sessions', async () => {
  const { v } = await registerAndVerify();
  const u = userByEmail('ali@example.com');
  const ctx = (body) => ({ body, user: u, token: v.body.accessToken });
  const req = await call(userCtrl.requestDeleteAccount, ctx({}));
  assert.equal(req.status, 200); assert.equal(req.body.requiresPassword, true);
  const code = T.lastCode('delete', 'ali@example.com');
  assert.equal((await call(userCtrl.deleteAccount, ctx({ code, password: 'wrong' }))).body.code, 'PASSWORD_WRONG');
  assert.equal((await call(userCtrl.deleteAccount, ctx({ code: code === '000000' ? '111111' : '000000', password: 'Passw0rd!' }))).body.code, 'CODE_INVALID');
  const del = await call(userCtrl.deleteAccount, ctx({ code, password: 'Passw0rd!' }));
  assert.equal(del.status, 200, JSON.stringify(del.body));

  const gone = rows('user').find((x) => x.id === u.id);
  assert.equal(gone.email, `deleted+${u.id}@deleted.tikboz.invalid`); assert.equal(gone.name, 'Deleted user');
  assert.ok(gone.deletedAt); assert.equal(gone.points, 0n);
  assert.equal(rows('refreshToken').filter((t) => t.userId === u.id).length, 0);
  assert.equal(rows('emailOtp').length, 0);
  const ledger = rows('pointLog').filter((p) => p.userId === u.id);
  assert.equal(ledger.reduce((s, p) => s + p.delta, 0n), 0n, 'ledger stays consistent (bonus then deduction)');
  assert.equal((await call([authRequired, (_q, res) => res.json({})], { token: v.body.accessToken })).status, 401);
  assert.equal((await call(auth.login, { body: { email: 'ali@example.com', password: 'Passw0rd!', deviceId: DEV(1) } })).status, 401);
  // the e-mail is free again; the same device can sign up again but gets no second welcome bonus
  const again = await call(auth.signup, { body: signupBody() });
  assert.equal(again.status, 201);
  const v2 = await call(auth.verifyEmail, { body: { email: 'ali@example.com', code: T.lastCode('verify', 'ali@example.com'), deviceId: DEV(1) } });
  assert.equal(v2.status, 200); assert.equal(v2.body.welcomeBonus, '0');
});

test('admin accounts cannot be deleted from the app', async () => {
  const { v } = await registerAndVerify();
  const u = userByEmail('ali@example.com'); u.role = 'ADMIN';
  const r = await call(userCtrl.requestDeleteAccount, { user: u, token: v.body.accessToken });
  assert.equal(r.status, 403); assert.equal(r.body.code, 'ADMIN_ACCOUNT');
});
