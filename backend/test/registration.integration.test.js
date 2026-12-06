const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const http = require('node:http');
const bcrypt = require('bcrypt');
const { PrismaClient } = require('@prisma/client');
const { signupVerified, verificationCodeFor } = require('./helpers/signupVerified');

const prisma = new PrismaClient();
let server;
let baseUrl;

async function api(path, init = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    ...init,
    headers: {
      'content-type': 'application/json',
      ...(init.headers || {}),
    },
  });

  let body = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }

  return { response, body };
}

async function registerUser(prefix, overrides = {}) {
  const password = overrides.password || 'TestPassword123!';
  const email = overrides.email || `${prefix}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}@example.com`;
  const payload = {
    name: overrides.name || prefix,
    email,
    password,
    ...(overrides.referralCode ? { referralCode: overrides.referralCode } : {}),
    deviceId: overrides.deviceId || `test-device-${crypto.randomUUID()}`,
  };

  const result = await api('/api/auth/register', {
    method: 'POST',
    // `clientFeatures` = what the current app declares (older app versions are asked to update)
    body: JSON.stringify({ clientFeatures: ['email-otp'], ...payload }),
  });

  return { ...result, payload };
}

/** signup + e-mail verification (what a real user does before they can use the account) */
async function registerVerified(prefix, overrides = {}) {
  const password = overrides.password || 'TestPassword123!';
  const email = overrides.email || `${prefix}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}@example.com`;
  const payload = {
    name: overrides.name || prefix,
    email,
    password,
    ...(overrides.referralCode ? { referralCode: overrides.referralCode } : {}),
    deviceId: overrides.deviceId || `test-device-${crypto.randomUUID()}`,
  };
  const result = await signupVerified(api, payload);
  return { ...result, payload };
}

test.before(async () => {
  const app = require('../src/app');
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  await prisma.$disconnect();
  if (server) {
    await new Promise((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

test('signup creates an UNVERIFIED user: hashed password, no tokens, no bonus, no login; verification releases the bonus once', async () => {
  const { response, body, payload } = await registerUser('register-success');

  assert.equal(response.status, 201, JSON.stringify(body));
  assert.equal(body.success, true);
  assert.equal(body.needsVerification, true);
  assert.equal(body.accessToken, undefined, 'no tokens before the e-mail is verified');
  assert.equal(body.refreshToken, undefined);
  assert.equal(body.user, undefined);

  const pending = await prisma.user.findUnique({ where: { email: payload.email } });
  assert.ok(pending, 'user should exist in PostgreSQL');
  assert.equal(pending.emailVerified, false);
  assert.notEqual(pending.password, payload.password);
  assert.equal(await bcrypt.compare(payload.password, pending.password), true);
  assert.equal(pending.points, 0n, 'no welcome bonus before verification');
  assert.equal(pending.deviceId, null, 'the device is only claimed at verification');
  assert.equal(await prisma.pointLog.count({ where: { userId: pending.id, reason: 'SIGNUP_BONUS' } }), 0);

  // correct password but unverified e-mail: login is refused
  const early = await api('/api/auth/login', { method: 'POST', body: JSON.stringify({ email: payload.email, password: payload.password }) });
  assert.equal(early.response.status, 403, JSON.stringify(early.body));
  assert.equal(early.body.code, 'EMAIL_NOT_VERIFIED');

  // a wrong code is refused; the right one verifies, signs the user in and pays the welcome bonus
  const wrong = await api('/api/auth/verify-email', { method: 'POST', body: JSON.stringify({ email: payload.email, code: '000000', deviceId: payload.deviceId }) });
  assert.equal(wrong.response.status, 400, JSON.stringify(wrong.body));
  assert.equal(wrong.body.code, 'CODE_INVALID');

  const code = verificationCodeFor(payload.email);
  const verify = await api('/api/auth/verify-email', { method: 'POST', body: JSON.stringify({ email: payload.email, code, deviceId: payload.deviceId }) });
  assert.equal(verify.response.status, 200, JSON.stringify(verify.body));
  assert.equal(verify.body.user.email, payload.email);
  assert.equal(verify.body.user.gender, null);
  assert.equal(verify.body.user.countryCode, null);
  assert.equal(verify.body.user.points, '5000');
  assert.equal(verify.body.user.totalEarned, '5000');
  assert.equal(verify.body.user.totalSpent, '0');
  assert.equal(verify.body.user.password, undefined);
  assert.ok(verify.body.accessToken);
  assert.ok(verify.body.refreshToken);

  const user = await prisma.user.findUnique({ where: { id: verify.body.user.id } });
  assert.equal(user.emailVerified, true);
  assert.equal(user.points, 5000n);
  assert.equal(user.totalEarned, 5000n);
  assert.equal(user.totalSpent, 0n);
  assert.equal(user.deviceId, payload.deviceId);

  const signupLogs = await prisma.pointLog.findMany({ where: { userId: user.id, reason: 'SIGNUP_BONUS' } });
  assert.equal(signupLogs.length, 1);
  assert.equal(signupLogs[0].delta, 5000n);
  assert.equal(signupLogs[0].balanceAfter, 5000n);

  // the code is single-use: replaying it never pays a second bonus
  const replay = await api('/api/auth/verify-email', { method: 'POST', body: JSON.stringify({ email: payload.email, code, deviceId: payload.deviceId }) });
  assert.ok([400, 409].includes(replay.response.status), JSON.stringify(replay.body));
  assert.equal(await prisma.pointLog.count({ where: { userId: user.id, reason: 'SIGNUP_BONUS' } }), 1);

  const login = await api('/api/auth/login', { method: 'POST', body: JSON.stringify({ email: payload.email, password: payload.password }) });
  assert.equal(login.response.status, 200, JSON.stringify(login.body));
});

test('signup with an already-registered e-mail: 409 EMAIL_USED once verified; an unverified one only re-sends the code', async () => {
  const email = `duplicate-${Date.now()}-${crypto.randomBytes(3).toString('hex')}@example.com`;

  const first = await registerUser('duplicate-first', { email });
  assert.equal(first.response.status, 201, JSON.stringify(first.body));

  // still unverified: an immediate second attempt is held back by the 60 s resend cool-down ...
  const tooSoon = await registerUser('duplicate-soon', { email });
  assert.equal(tooSoon.response.status, 429, JSON.stringify(tooSoon.body));
  assert.equal(tooSoon.body.code, 'RESEND_COOLDOWN');
  // ... and after the cool-down it only re-sends the code: it must NOT replace the first password
  const pendingUser = await prisma.user.findUnique({ where: { email } });
  await prisma.emailOtp.updateMany({ where: { userId: pendingUser.id }, data: { createdAt: new Date(Date.now() - 120000) } });
  const second = await registerUser('duplicate-second', { email, password: 'AnotherPassword456!' });
  assert.equal(second.response.status, 201, JSON.stringify(second.body));
  const stored = await prisma.user.findUnique({ where: { email } });
  assert.equal(await bcrypt.compare(first.payload.password, stored.password), true, 'first password is kept');
  assert.equal(await bcrypt.compare('AnotherPassword456!', stored.password), false);

  const verify = await api('/api/auth/verify-email', { method: 'POST', body: JSON.stringify({ email, code: verificationCodeFor(email), deviceId: first.payload.deviceId }) });
  assert.equal(verify.response.status, 200, JSON.stringify(verify.body));

  const third = await registerUser('duplicate-third', { email });
  assert.equal(third.response.status, 409, JSON.stringify(third.body));
  assert.equal(third.body.success, false);
  assert.equal(third.body.code, 'EMAIL_USED');

  const users = await prisma.user.findMany({ where: { email } });
  assert.equal(users.length, 1);
});

test('signup works without referralCode', async () => {
  const { response, body } = await registerVerified('no-referral');
  assert.equal(response.status, 200, JSON.stringify(body));
  assert.equal(body.success, true);
});

test('referral bonus is paid to the inviter exactly once, and only after the invited user verifies the e-mail', async () => {
  const inviter = await registerVerified('inviter');
  assert.equal(inviter.response.status, 200, JSON.stringify(inviter.body));

  const referred = await registerUser('referred-user', { referralCode: inviter.body.user.referralCode });
  assert.equal(referred.response.status, 201, JSON.stringify(referred.body));

  const createdUser = await prisma.user.findUnique({ where: { email: referred.payload.email } });
  assert.equal(createdUser.referredById, inviter.body.user.id);
  assert.equal(await prisma.pointLog.count({ where: { userId: inviter.body.user.id, reason: 'REFERRAL_BONUS' } }), 0, 'nothing is paid before verification');
  assert.equal((await prisma.user.findUnique({ where: { id: inviter.body.user.id } })).points, 5000n);

  const verify = await api('/api/auth/verify-email', {
    method: 'POST',
    body: JSON.stringify({ email: referred.payload.email, code: verificationCodeFor(referred.payload.email), deviceId: referred.payload.deviceId }),
  });
  assert.equal(verify.response.status, 200, JSON.stringify(verify.body));

  const referralLogs = await prisma.pointLog.findMany({
    where: { userId: inviter.body.user.id, reason: 'REFERRAL_BONUS', refType: 'User', refId: verify.body.user.id },
  });
  assert.equal(referralLogs.length, 1);
  assert.equal(referralLogs[0].delta, 2500n);

  const inviterAfter = await prisma.user.findUnique({ where: { id: inviter.body.user.id } });
  assert.equal(inviterAfter.points, 7500n);
  assert.equal(inviterAfter.totalEarned, 7500n);

  // the invite is recorded for the referral wheel / leaderboard
  const invite = await prisma.referralInvite.findUnique({ where: { refereeId: verify.body.user.id } });
  assert.ok(invite, 'a ReferralInvite row exists');
  assert.equal(invite.referrerId, inviter.body.user.id);
});

test('signup rejects invalid referralCode with business error and no user creation', async () => {
  const email = `invalid-ref-${Date.now()}-${crypto.randomBytes(3).toString('hex')}@example.com`;
  const result = await registerUser('invalid-referral', {
    email,
    referralCode: 'BADCODE',
  });

  assert.equal(result.response.status, 400, JSON.stringify(result.body));
  assert.equal(result.body.success, false);
  assert.equal(result.body.code, 'INVALID_REFERRAL_CODE');

  const user = await prisma.user.findUnique({ where: { email } });
  assert.equal(user, null);
});

test('legacy user (verified before TIKBOZ) with missing gender/countryCode can login and complete profile without losing data', async () => {
  const email = `legacy-${Date.now()}-${crypto.randomBytes(3).toString('hex')}@example.com`;
  const password = 'LegacyPassword123!';
  const hash = await bcrypt.hash(password, 10);

  // the migration marks every pre-existing account as verified; the fixture does the same explicitly
  const legacyUser = await prisma.user.create({
    data: {
      email,
      password: hash,
      name: 'Legacy User',
      role: 'USER',
      referralCode: `LEG${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
      points: 1234n,
      totalEarned: 5678n,
      gender: null,
      countryCode: null,
      emailVerified: true,
      emailVerifiedAt: new Date(),
    },
  });

  const login = await api('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password }),
  });
  assert.equal(login.response.status, 200, JSON.stringify(login.body));
  assert.equal(login.body.user.id, legacyUser.id);
  assert.equal(login.body.user.email, email);
  assert.equal(login.body.user.gender, null);
  assert.equal(login.body.user.countryCode, null);

  const complete = await api('/api/user/profile/complete', {
    method: 'POST',
    headers: { authorization: `Bearer ${login.body.accessToken}` },
    body: JSON.stringify({ gender: 'MALE', countryCode: 'DZ' }),
  });
  assert.equal(complete.response.status, 200, JSON.stringify(complete.body));
  assert.equal(complete.body.profileStatus.isComplete, true);

  const after = await prisma.user.findUnique({ where: { id: legacyUser.id } });
  assert.equal(after.id, legacyUser.id);
  assert.equal(after.email, email);
  assert.equal(after.points, 1234n);
  assert.equal(after.totalEarned, 5678n);
  assert.equal(after.gender, 'MALE');
  assert.equal(after.countryCode, 'DZ');
  const signupLogs = await prisma.pointLog.findMany({
    where: { userId: legacyUser.id, reason: 'SIGNUP_BONUS' },
  });
  assert.equal(signupLogs.length, 0);
});

test('new user signup -> verify e-mail -> profile incomplete -> complete profile -> profile complete', async () => {
  const { response, body } = await registerVerified('new-user-flow');
  assert.equal(response.status, 200, JSON.stringify(body));
  assert.equal(body.user.gender, null);
  assert.equal(body.user.countryCode, null);

  const campaigns = await api('/api/campaigns', {
    method: 'POST',
    headers: { authorization: `Bearer ${body.accessToken}` },
    body: JSON.stringify({
      type: 'LIKES',
      targetUrl: 'https://www.tiktok.com/@newuser/video/1234567890',
      quantity: 10,
    }),
  });
  assert.equal(campaigns.response.status, 403, JSON.stringify(campaigns.body));
  assert.equal(campaigns.body.code, 'PROFILE_INCOMPLETE');

  const complete = await api('/api/user/profile/complete', {
    method: 'POST',
    headers: { authorization: `Bearer ${body.accessToken}` },
    body: JSON.stringify({ gender: 'FEMALE', countryCode: 'MA' }),
  });
  assert.equal(complete.response.status, 200, JSON.stringify(complete.body));
  assert.equal(complete.body.profileStatus.isComplete, true);

  const user = await prisma.user.findUnique({ where: { id: body.user.id } });
  assert.equal(user.gender, 'FEMALE');
  assert.equal(user.countryCode, 'MA');
});
