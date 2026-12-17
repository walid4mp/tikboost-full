/**
 * TIKBOZ v1.6 — admin permissions / no privilege escalation, legal links, maintenance enforcement, updates.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const T = require('./helpers/offline');
const { call } = require('./helpers/http');
const perms = require('../src/middleware/adminPermissions');
const adminCtrl = require('../src/controllers/admin.controller');
const maintenance = require('../src/services/maintenance.service');
const publicCtrl = require('../src/controllers/public.controller');
const { updateSettings, getSettings } = require('../src/services/appSettings.service');
const { signAccess } = require('../src/utils/jwt');

const rows = (m) => T.fake._state()[m];
let seq = 0;
async function user(over = {}) {
  seq += 1;
  const bcrypt = require('bcrypt');
  return T.fake.user.create({ data: { email: `a${seq}-${Date.now()}@example.com`, name: `A ${seq}`, password: await bcrypt.hash('Secret-pass-1', 4), referralCode: `A${seq}X${Date.now()}`, deviceId: `ad${seq}-${Date.now()}`.padEnd(40, 'x'), emailVerified: true, ...over } });
}
test.beforeEach(() => { T.reset(); maintenance.invalidate(); });

test('PERM 1. least privilege: role defaults, explicit lists, high-risk permissions never default', () => {
  assert.equal(perms.hasAdminPermission({ role: 'SUPER_ADMIN' }, 'password_reset_reveal'), true);
  assert.equal(perms.hasAdminPermission({ role: 'ADMIN', adminPermissions: [] }, 'points'), true);
  assert.equal(perms.hasAdminPermission({ role: 'ADMIN', adminPermissions: [] }, 'password_reset_reveal'), false);
  assert.equal(perms.hasAdminPermission({ role: 'ADMIN', adminPermissions: [] }, 'points_bulk'), false);
  assert.equal(perms.hasAdminPermission({ role: 'ADMIN', adminPermissions: [] }, 'admins'), false);
  assert.equal(perms.hasAdminPermission({ role: 'MODERATOR', adminPermissions: null }, 'points'), false);
  assert.equal(perms.hasAdminPermission({ role: 'FINANCE', adminPermissions: [] }, 'points'), true);
  assert.equal(perms.hasAdminPermission({ role: 'FINANCE', adminPermissions: ['payments', 'purchases'] }, 'payments'), false, 'v2.0: payment permissions no longer exist');
  assert.equal(perms.hasAdminPermission({ role: 'MODERATOR', adminPermissions: ['points'] }, 'points'), true);
  assert.equal(perms.hasAdminPermission({ role: 'USER', adminPermissions: ['*'] }, 'users'), false, 'a USER is never staff');
});

test('PERM 2. no escalation: only a Super Admin changes roles; nobody changes his own; SUPER_ADMIN needs his password', async () => {
  const sup = await user({ role: 'SUPER_ADMIN' });
  const adm = await user({ role: 'ADMIN' });
  const target = await user();
  // ADMIN cannot promote anybody (router guard + controller guard)
  const r1 = await call([perms.requireSuperAdmin, adminCtrl.updateRole], { user: adm, params: { id: target.id }, body: { role: 'SUPER_ADMIN' } });
  assert.equal(r1.status, 403);
  const r1b = await call(adminCtrl.updateRole, { user: adm, params: { id: adm.id }, body: { role: 'SUPER_ADMIN' } });
  assert.equal(r1b.status, 403, 'controller refuses too');
  // ADMIN cannot sneak a role through the generic user update
  const r2 = await call(adminCtrl.updateUser, { user: adm, params: { id: target.id }, body: { role: 'SUPER_ADMIN' } });
  assert.equal(r2.status, 400);
  assert.equal(rows('user').find((u) => u.id === target.id).role, 'USER');
  // Super Admin: no self change, password required for SUPER_ADMIN
  assert.equal((await call(adminCtrl.updateRole, { user: sup, params: { id: sup.id }, body: { role: 'ADMIN' } })).status, 403);
  assert.equal((await call(adminCtrl.updateRole, { user: sup, params: { id: target.id }, body: { role: 'SUPER_ADMIN' } })).status, 401);
  const ok = await call(adminCtrl.updateRole, { user: sup, params: { id: target.id }, body: { role: 'SUPER_ADMIN', confirmPassword: 'Secret-pass-1' } });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(rows('user').find((u) => u.id === target.id).sessionVersion, 1, 'sessions renewed after a role change');
});

test('PERM 3. a moderator / admin cannot ban, freeze or delete a staff account; nobody bans himself', async () => {
  const sup = await user({ role: 'SUPER_ADMIN' });
  const mod = await user({ role: 'MODERATOR' });
  assert.equal((await call(adminCtrl.banUser, { user: mod, params: { id: sup.id }, body: { reason: 'x' } })).status, 403);
  assert.equal((await call(adminCtrl.freezeUser, { user: mod, params: { id: sup.id } })).status, 403);
  assert.equal((await call(adminCtrl.banUser, { user: mod, params: { id: mod.id }, body: {} })).status, 403);
  assert.equal(rows('user').find((u) => u.id === sup.id).status, 'ACTIVE');
});

test('PERM 4. reset requests list never exposes the code; reveal needs a reason and is audited', async () => {
  const sup = await user({ role: 'SUPER_ADMIN' });
  const u = await user();
  const auth = require('../src/controllers/auth.controller');
  await call(auth.forgotPassword, { body: { email: u.email } });
  const list = await call(adminCtrl.listPasswordResetRequests, { user: sup, query: {} });
  assert.equal(list.status, 200);
  assert.equal(list.body.items.length, 1);
  assert.equal(list.body.items[0].encryptedCode, undefined);
  assert.ok(!JSON.stringify(list.body).includes(T.lastCode('reset', u.email)));
  const noReason = await call(adminCtrl.revealPasswordResetCode, { user: sup, params: { id: list.body.items[0].id }, body: {} });
  assert.equal(noReason.status, 400);
  const rv = await call(adminCtrl.revealPasswordResetCode, { user: sup, params: { id: list.body.items[0].id }, body: { reason: 'user phoned support, identity checked' } });
  assert.equal(rv.body.code, T.lastCode('reset', u.email));
  assert.equal(rows('adminLog').filter((l) => l.action === 'PASSWORD_RESET_CODE_REVEAL').length, 1);
  const adm = await user({ role: 'ADMIN' });
  const denied = await call([perms.requireAdminPermission('password_reset_reveal'), adminCtrl.revealPasswordResetCode], { user: adm, params: { id: list.body.items[0].id }, body: { reason: 'try' } });
  assert.equal(denied.status, 403);
});

test('LINKS. old TikBoost / empty / http links are replaced by the official TIKBOZ pages; a valid https link is kept', async () => {
  await updateSettings({ app: { privacyUrl: 'https://tikboost.app/privacy', termsUrl: 'http://whsto.com/terms' } });
  let s = await getSettings();
  assert.equal(s.app.privacyUrl, 'https://whsto.com/tikboz/privacy/');
  assert.equal(s.app.termsUrl, 'https://whsto.com/tikboz/terms/');
  await updateSettings({ app: { termsUrl: 'https://whsto.com/tikboz/terms/v2/' } });
  s = await getSettings();
  assert.equal(s.app.termsUrl, 'https://whsto.com/tikboz/terms/v2/');
  const cfg = await call(publicCtrl.clientConfig, {});
  assert.equal(cfg.body.config.app.privacyUrl, 'https://whsto.com/tikboz/privacy/');
});

async function gate(path, token) {
  return call(maintenance.gate(), { originalUrl: path, token });
}

test('MAINT 1. FULL maintenance: API answers 503 MAINTENANCE; admin/state/health stay open; staff + exempt pass', async () => {
  const staff = await user({ role: 'ADMIN' });
  const tester = await user();
  const regular = await user();
  await updateSettings({ app: { maintenance: { enabled: true, mode: 'FULL', endsAt: new Date(Date.now() + 3600000).toISOString(), exemptEmails: [tester.email], exemptUserIds: [] } } });
  maintenance.invalidate();
  const tok = (u) => signAccess({ sub: u.id, role: u.role, tv: 0 });
  const blocked = await gate('/api/tasks', tok(regular));
  assert.equal(blocked.status, 503); assert.equal(blocked.body.code, 'MAINTENANCE');
  assert.ok(blocked.body.maintenance.secondsLeft > 3500, 'countdown data');
  assert.equal((await gate('/api/admin/stats')).body, undefined, 'admin API is never blocked');
  assert.equal((await gate('/api/app/state')).body, undefined);
  assert.equal((await gate('/api/tasks', tok(staff))).body, undefined, 'staff allowed');
  assert.equal((await gate('/api/tasks', tok(tester))).body, undefined, 'exempt test account allowed');
});

test('MAINT 2. PARTIAL maintenance blocks only the chosen features; switching off restores access at once', async () => {
  const u = await user();
  const tok = signAccess({ sub: u.id, role: 'USER', tv: 0 });
  await updateSettings({ app: { maintenance: { enabled: true, mode: 'PARTIAL', features: ['wheel'] } } });
  maintenance.invalidate();
  assert.equal((await gate('/api/wheel/spin', tok)).status, 503);
  assert.equal((await gate('/api/tasks', tok)).body, undefined);
  await updateSettings({ app: { maintenance: { enabled: false } } });
  maintenance.invalidate();
  assert.equal((await gate('/api/wheel/spin', tok)).body, undefined, '"retry" succeeds after the admin switches it off');
});

test('UPDATES. optional vs forced decision per build; unknown download hosts refused', async () => {
  await updateSettings({ updates: { latestVersion: '1.6.0', latestBuild: 13, minSupportedBuild: 12, downloadUrl: 'https://evil.example/app.apk' } });
  const s = await getSettings();
  assert.equal(s.updates.downloadUrl, '', 'a download link outside the trusted hosts is never stored');
  const st = (build) => call(publicCtrl.appState, { query: { build } });
  const old = await st(11); const prev = await st(12); const cur = await st(13);
  assert.equal(old.body.update.required, true); assert.equal(old.body.update.allowLater, false);
  assert.equal(prev.body.update.available, true); assert.equal(prev.body.update.required, false); assert.equal(prev.body.update.allowLater, true);
  assert.equal(cur.body.update.available, false);
  assert.equal(cur.body.links.privacyUrl, 'https://whsto.com/tikboz/privacy/');
});
