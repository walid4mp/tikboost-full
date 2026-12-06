/**
 * Seed / default-credential hardening. Offline: in-memory Prisma stand-in + functional bcrypt stub.
 * Covers the vulnerability found in the original repository: public admin credentials (admin1@tikboost.app /
 * Admin@123456 in render.yaml) re-applied on every boot, and boot-time overwriting of admin-edited wheel prizes.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const T = require('./helpers/offline');
const bcrypt = require('bcrypt');
const env = require('../src/config/env');
const seed = require('../src/scripts/seed');

const rows = (m) => T.fake._state()[m];
const STRONG = 'Tz9!hQ4#vL2@wX7pR';
const saved = {};
test.beforeEach(() => {
  T.reset();
  for (const k of ['NODE_ENV', 'SEED_ADMIN_EMAIL', 'SEED_ADMIN_PASSWORD', 'SEED_ADMIN_NAME', 'SEED_ADMIN_RESET_PASSWORD']) saved[k] = env[k];
  env.NODE_ENV = 'production'; env.SEED_ADMIN_EMAIL = 'admin1@tikboost.app'; env.SEED_ADMIN_NAME = 'Super Admin'; env.SEED_ADMIN_RESET_PASSWORD = false;
  env.SEED_ADMIN_PASSWORD = STRONG;
  delete process.env.DEV_ADMIN_PASSWORD;
});
test.afterEach(() => { Object.assign(env, saved); });

let n = 0;
async function mkAdmin(email, role, password, extra = {}) {
  return T.fake.user.create({ data: { email, name: email, role, password: await bcrypt.hash(password, 4), referralCode: `AD${++n}XYZ${n}`, emailVerified: true, sessionVersion: 0, points: 777n, status: 'ACTIVE', ...extra } });
}
const ok = (pw, u) => bcrypt.compare(pw, rows('user').find((r) => r.id === u.id).password);

test('isStrongSecret rejects short, published-default and low-entropy values', () => {
  for (const bad of ['', 'short', 'Admin@123456', 'admin@123456', 'ChangeMeBeforeProduction_2026!', 'aaaaaaaaaaaaaaaa', '1111111111111111']) assert.equal(seed.isStrongSecret(bad), false, bad);
  assert.equal(seed.isStrongSecret(STRONG), true);
});

test('production: a weak or default SEED_ADMIN_PASSWORD never creates or changes an admin', async () => {
  for (const weak of ['Admin@123456', 'ChangeMeBeforeProduction_2026!', 'short1!']) {
    env.SEED_ADMIN_PASSWORD = weak;
    assert.deepEqual(await seed.ensureEnvAdmin(), { skipped: 'WEAK_PASSWORD' });
  }
  assert.equal(rows('user').length, 0);
});

test('production: env admin is created once, verified, hashed, and never reset on later boots', async () => {
  const r1 = await seed.ensureEnvAdmin();
  assert.equal(r1.created, true);
  const u = rows('user')[0];
  assert.equal(u.role, 'SUPER_ADMIN'); assert.equal(u.emailVerified, true, 'admin can sign in (not blocked by the e-mail gate)');
  assert.notEqual(u.password, STRONG); assert.equal(await ok(STRONG, u), true);

  // the admin changes password / loses points / gets frozen in the panel; the next boot must not undo any of it
  const mine = 'My-Own-Panel-Password-1!';
  await T.fake.user.update({ where: { id: u.id }, data: { password: await bcrypt.hash(mine, 4), points: 5n, status: 'FROZEN' } });
  env.SEED_ADMIN_PASSWORD = 'Another-Strong-Secret-9!';
  const r2 = await seed.ensureEnvAdmin();
  assert.equal(r2.created, false); assert.deepEqual(r2.updated, []);
  const after = rows('user')[0];
  assert.equal(await ok(mine, after), true, 'password edited by the admin survives the restart');
  assert.equal(after.points, 5n); assert.equal(after.status, 'FROZEN');

  // explicit one-boot opt-in resets the password and revokes sessions
  env.SEED_ADMIN_RESET_PASSWORD = true;
  const r3 = await seed.ensureEnvAdmin();
  assert.ok(r3.updated.includes('password'));
  assert.equal(await ok('Another-Strong-Secret-9!', after), true);
  assert.equal(rows('user')[0].sessionVersion, 1);
});

test('production: publicly known default passwords are rotated at boot; nothing else is touched', async () => {
  const DEF = 'Admin@123456';
  const a1 = await mkAdmin('admin1@tikboost.app', 'SUPER_ADMIN', DEF);
  const a2 = await mkAdmin('admin2@tikboost.app', 'ADMIN', DEF);
  const a3 = await mkAdmin('admin3@tikboost.app', 'ADMIN', 'ChangeMeBeforeProduction_2026!');
  const good = await mkAdmin('owner@whsto.com', 'ADMIN', 'Strong-Private-Pass-77!');
  const regular = await mkAdmin('user@example.com', 'USER', DEF); // a normal user is never touched
  await T.fake.refreshToken.create({ data: { userId: a1.id, tokenHash: 'h1', expiresAt: new Date(Date.now() + 1e9), revoked: false } });
  await T.fake.refreshToken.create({ data: { userId: a2.id, tokenHash: 'h2', expiresAt: new Date(Date.now() + 1e9), revoked: false } });
  const lines = []; const w = console.warn; console.warn = (...a) => lines.push(a.join(' '));
  let res;
  try { res = await seed.remediateDefaultAdminCredentials(); } finally { console.warn = w; }

  assert.deepEqual(res.rotated.map((r) => r.email).sort(), ['admin1@tikboost.app', 'admin2@tikboost.app', 'admin3@tikboost.app']);
  assert.equal(await ok(DEF, a1), false, 'public default no longer works'); assert.equal(await ok(STRONG, a1), true, 'env admin continues with the private secret');
  assert.equal(await ok(DEF, a2), false); assert.equal(await ok(STRONG, a2), false, 'non-env admins are disabled, not given the env secret');
  assert.equal(await ok('ChangeMeBeforeProduction_2026!', a3), false);
  assert.equal(await ok('Strong-Private-Pass-77!', good), true, 'a private password is untouched');
  assert.equal(await ok(DEF, regular), true, 'only admin roles are remediated');
  assert.equal(rows('user').find((u) => u.id === a1.id).sessionVersion, 1, 'sessions of rotated accounts are revoked');
  assert.equal(rows('user').find((u) => u.id === good.id).sessionVersion, 0);
  assert.equal(rows('refreshToken').filter((t) => t.revoked).length, 2);
  for (const u of rows('user')) { assert.equal(u.points, 777n, 'no balance is lost'); assert.equal(u.status, 'ACTIVE'); }
  assert.equal(rows('user').length, 5, 'no account deleted');
  assert.ok(lines.length === 3 && lines.every((l) => !l.includes(DEF) && !l.includes(STRONG)), 'log lines never contain a password');

  const again = await seed.remediateDefaultAdminCredentials();
  assert.deepEqual(again.rotated, [], 'idempotent: second boot rotates nothing');

  // weak env secret: the env admin is disabled instead of being given the weak value
  await T.fake.user.update({ where: { id: a1.id }, data: { password: await bcrypt.hash(DEF, 4) } });
  env.SEED_ADMIN_PASSWORD = DEF;
  const weak = await seed.remediateDefaultAdminCredentials();
  assert.equal(weak.rotated[0].replacedWithEnvSecret, false);
  assert.equal(await ok(DEF, a1), false);
});

test('remediation is skipped outside production; dev admins are never created in production', async () => {
  await mkAdmin('admin1@tikboost.app', 'SUPER_ADMIN', 'Admin@123456');
  env.NODE_ENV = 'development';
  assert.deepEqual((await seed.remediateDefaultAdminCredentials()).rotated, []);
  env.NODE_ENV = 'production';
  assert.deepEqual((await seed.ensureDevAdmins()).created, []);
  assert.equal(rows('user').length, 1);
});

test('development: convenience admins get private random passwords (never the old public one) and are created once', async () => {
  env.NODE_ENV = 'development';
  const logs = []; const l = console.log; console.log = (...a) => logs.push(a.join(' '));
  let r;
  try { r = await seed.ensureDevAdmins(); } finally { console.log = l; }
  assert.deepEqual(r.created, ['admin1@tikboost.app', 'admin2@tikboost.app']);
  for (const u of rows('user')) { assert.equal(u.emailVerified, true); assert.equal(await bcrypt.compare('Admin@123456', u.password), false); }
  assert.notEqual(rows('user')[0].password, rows('user')[1].password);
  assert.equal(logs.filter((x) => x.includes('[dev only]')).length, 2);
  assert.deepEqual((await seed.ensureDevAdmins()).created, [], 'second boot creates nothing');
});

test('default wheel prizes / packages are seeded once; admin edits and deletions survive every restart', async () => {
  await seed.ensureWheel(); await seed.ensurePackages();
  assert.equal(rows('wheelPrize').length, 10); assert.equal(rows('pointPackage').length, 5);
  const p0 = rows('wheelPrize').find((p) => p.sortOrder === 0);
  await T.fake.wheelPrize.update({ where: { id: p0.id }, data: { weight: 99, label: 'جائزتي', isActive: false } });
  await T.fake.wheelPrize.delete({ where: { id: rows('wheelPrize').find((p) => p.sortOrder === 5).id } });
  const pk = rows('pointPackage')[0]; await T.fake.pointPackage.update({ where: { id: pk.id }, data: { priceCents: 12345 } });
  await seed.ensureWheel(); await seed.ensurePackages(); await seed.ensureWheel();
  assert.equal(rows('wheelPrize').length, 9, 'a deleted prize is not resurrected');
  const again = rows('wheelPrize').find((p) => p.id === p0.id);
  assert.deepEqual([again.weight, again.label, again.isActive], [99, 'جائزتي', false], 'odds/label/active edited in the panel are kept');
  assert.equal(rows('pointPackage').find((p) => p.id === pk.id).priceCents, 12345);
});

test('an existing production database (prizes but no seed marker) is left exactly as it is', async () => {
  await T.fake.wheelPrize.create({ data: { label: 'Mine', points: 1n, weight: 3, sortOrder: 0, isActive: true } });
  await seed.ensureWheel();
  assert.equal(rows('wheelPrize').length, 1); assert.equal(rows('wheelPrize')[0].label, 'Mine');
  assert.ok(rows('appSetting').some((s) => s.key === 'seed.wheel.v1'));
});

test('regression guard: the published default admin password is not committed anywhere it could be used', () => {
  const root = path.join(__dirname, '..');
  const files = [path.join(root, '..', 'render.yaml'), path.join(root, '.env.example')];
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (e.name === 'node_modules' ? [] : walk(path.join(d, e.name))) : [path.join(d, e.name)]));
  files.push(...walk(path.join(root, 'src')).filter((f) => /\.(js|json|ya?ml)$/.test(f)));
  const offenders = files.filter((f) => fs.existsSync(f) && fs.readFileSync(f, 'utf8').includes('Admin@123456')).map((f) => path.relative(path.join(root, '..'), f));
  assert.deepEqual(offenders, ['backend/src/scripts/seed.js'], 'only the deny-list in seed.js may mention it');
});
