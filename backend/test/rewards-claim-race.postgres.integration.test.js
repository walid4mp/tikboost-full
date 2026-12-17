/**
 * Rewarded ads: a reward session pays once. Parallel claims of the same session (double tap, replayed
 * request) must credit the points a single time; the other claims get 409.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const http = require('node:http');
const { PrismaClient } = require('@prisma/client');
const { signupVerified } = require('./helpers/signupVerified');

const prisma = new PrismaClient();
let server;
let baseUrl;

async function api(path, init = {}) {
  const response = await fetch(`${baseUrl}${path}`, { ...init, headers: { 'content-type': 'application/json', ...(init.headers || {}) } });
  let body = null;
  try { body = await response.json(); } catch { body = null; }
  return { response, body };
}

test.before(async () => {
  const app = require('../src/app');
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  await prisma.$disconnect();
  if (server) await new Promise((resolve) => server.close(resolve));
});

test('parallel claims of one rewarded-ad session credit the points once', async () => {
  const email = `ad-race-${Date.now()}-${crypto.randomBytes(3).toString('hex')}@example.com`;
  const signed = await signupVerified(api, { name: 'Ad race', email, password: 'TestPassword123!', deviceId: `dev-${crypto.randomUUID()}` });
  assert.equal(signed.response.status, 200, JSON.stringify(signed.body));
  const auth = { authorization: `Bearer ${signed.body.accessToken}` };

  const start = await api('/api/rewards/ad/start', { method: 'POST', headers: auth, body: '{}' });
  assert.equal(start.response.status, 200, JSON.stringify(start.body));
  const before = await prisma.user.findUnique({ where: { email } });

  const claims = await Promise.all(Array.from({ length: 6 }, () => api('/api/rewards/ad/claim', {
    method: 'POST', headers: auth, body: JSON.stringify({ sessionId: start.body.sessionId }),
  })));
  const ok = claims.filter((c) => c.response.status === 200);
  assert.equal(ok.length, 1, JSON.stringify(claims.map((c) => [c.response.status, c.body && c.body.message])));
  for (const c of claims) if (c.response.status !== 200) assert.equal(c.response.status, 409);

  const after = await prisma.user.findUnique({ where: { email } });
  assert.equal(after.points - before.points, BigInt(ok[0].body.rewardPoints));
  const usage = await prisma.dailyUsage.findFirst({ where: { userId: after.id } });
  assert.equal(Number(usage.rewardedAdsClaimed), 1);
});

test('parallel daily-login claims pay once (gamification claims are serialised per user)', async () => {
  const email = `login-race-${Date.now()}-${crypto.randomBytes(3).toString('hex')}@example.com`;
  const signed = await signupVerified(api, { name: 'Login race', email, password: 'TestPassword123!', deviceId: `dev-${crypto.randomUUID()}` });
  assert.equal(signed.response.status, 200, JSON.stringify(signed.body));
  const auth = { authorization: `Bearer ${signed.body.accessToken}` };
  const before = await prisma.user.findUnique({ where: { email } });

  const claims = await Promise.all(Array.from({ length: 6 }, () => api('/api/rewards/login/claim', { method: 'POST', headers: auth, body: '{}' })));
  const ok = claims.filter((c) => c.response.status === 200);
  assert.equal(ok.length, 1, JSON.stringify(claims.map((c) => [c.response.status, c.body && c.body.code])));
  for (const c of claims) if (c.response.status !== 200) assert.equal(c.body.code, 'LOGIN_ALREADY_CLAIMED');
  const after = await prisma.user.findUnique({ where: { email } });
  assert.equal(after.points - before.points, BigInt(ok[0].body.rewardPoints));
});

test('different claims in parallel do not erase each other (login + chest), and neither can be claimed again', async () => {
  const email = `mix-race-${Date.now()}-${crypto.randomBytes(3).toString('hex')}@example.com`;
  const signed = await signupVerified(api, { name: 'Mix race', email, password: 'TestPassword123!', deviceId: `dev-${crypto.randomUUID()}` });
  assert.equal(signed.response.status, 200, JSON.stringify(signed.body));
  const auth = { authorization: `Bearer ${signed.body.accessToken}` };
  const before = await prisma.user.findUnique({ where: { email } });

  const rounds = await Promise.all([
    api('/api/rewards/login/claim', { method: 'POST', headers: auth, body: '{}' }),
    api('/api/rewards/chest/open', { method: 'POST', headers: auth, body: '{}' }),
    api('/api/rewards/login/claim', { method: 'POST', headers: auth, body: '{}' }),
    api('/api/rewards/chest/open', { method: 'POST', headers: auth, body: '{}' }),
  ]);
  const codes = rounds.map((r) => r.response.status);
  assert.deepEqual(codes.filter((c) => c === 200).length, 2, JSON.stringify(rounds.map((r) => [r.response.status, r.body && r.body.code])));

  const again = await Promise.all([
    api('/api/rewards/login/claim', { method: 'POST', headers: auth, body: '{}' }),
    api('/api/rewards/chest/open', { method: 'POST', headers: auth, body: '{}' }),
  ]);
  assert.deepEqual(again.map((r) => r.body.code), ['LOGIN_ALREADY_CLAIMED', 'CHEST_ALREADY_OPENED']);

  const paid = rounds.filter((r) => r.response.status === 200).reduce((sum, r) => sum + BigInt(r.body.rewardPoints || 0), 0n);
  const after = await prisma.user.findUnique({ where: { email } });
  assert.equal(after.points - before.points, paid);
});
