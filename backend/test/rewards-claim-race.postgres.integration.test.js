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
  for (const c of claims) if (c.response.status !== 200) assert.ok(['LOGIN_ALREADY_CLAIMED', 'CLAIM_IN_PROGRESS'].includes(c.body.code), c.body.code);
  const after = await prisma.user.findUnique({ where: { email } });
  assert.equal(after.points - before.points, BigInt(ok[0].body.rewardPoints));
});
