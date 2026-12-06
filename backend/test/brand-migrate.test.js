/** TIKBOZ rebrand of stored settings: replaces only old built-in defaults, keeps admin customisations, idempotent. */
const test = require('node:test');
const assert = require('node:assert/strict');
const T = require('./helpers/offline');
const { applyBrandRules, migrateBrandSettings } = require('../src/scripts/brand-migrate');
const { SETTINGS_KEY, DEFAULT_SETTINGS } = require('../src/services/appSettings.service');

test.beforeEach(() => T.reset());

const oldDefaults = () => ({
  app: { name: 'tikboost.wh', privacyUrl: 'https://WHSTO.com/tikboost/privacy/', termsUrl: 'https://whsto.com/tikboost/terms', supportEmail: 'owner@example.org', contactLinks: [{ key: 'email', value: 'owner@example.org' }] },
  notifications: { reviewTitle: 'قيّم tikboost.wh ⭐', reviewBody: 'x' },
  rewards: { signupBonusPoints: 7777 },
});

test('old built-in brand values are replaced, everything else is preserved byte for byte', () => {
  const src = oldDefaults();
  const { next, changed } = applyBrandRules(src);
  assert.deepEqual(changed, ['app.name', 'app.privacyUrl', 'app.termsUrl', 'notifications.reviewTitle']);
  assert.equal(next.app.name, 'TIKBOZ');
  assert.equal(next.app.privacyUrl, 'https://WHSTO.com/tikboz/privacy/'); assert.equal(next.app.termsUrl, 'https://WHSTO.com/tikboz/terms/');
  assert.equal(next.notifications.reviewTitle, 'قيّم TIKBOZ ⭐');
  assert.equal(next.app.supportEmail, 'owner@example.org'); assert.deepEqual(next.app.contactLinks, src.app.contactLinks); assert.equal(next.rewards.signupBonusPoints, 7777);
  assert.equal(src.app.name, 'tikboost.wh', 'the input object is not mutated');
});

test('values customised by the admin are never overwritten, and a second run changes nothing', async () => {
  const custom = { app: { name: 'My Custom Brand', privacyUrl: 'https://example.org/privacy', termsUrl: 'https://WHSTO.com/tikboz/terms/' }, notifications: { reviewTitle: 'Rate us!' } };
  assert.deepEqual(applyBrandRules(custom).changed, []);

  await T.fake.appSetting.create({ data: { key: SETTINGS_KEY, valueJson: oldDefaults() } });
  const first = await migrateBrandSettings();
  assert.equal(first.changed.length, 4);
  const stored = (await T.fake.appSetting.findUnique({ where: { key: SETTINGS_KEY } })).valueJson;
  assert.equal(stored.app.name, 'TIKBOZ'); assert.equal(stored.rewards.signupBonusPoints, 7777);
  assert.deepEqual((await migrateBrandSettings()).changed, [], 'idempotent');
});

test('no stored settings row (fresh database) is a no-op; the built-in defaults are already TIKBOZ', async () => {
  assert.deepEqual(await migrateBrandSettings(), { changed: [] });
  assert.equal(T.fake._state().appSetting.length, 0);
  assert.equal(DEFAULT_SETTINGS.app.name, 'TIKBOZ');
  assert.ok(DEFAULT_SETTINGS.app.privacyUrl.includes('/tikboz/') && DEFAULT_SETTINGS.app.termsUrl.includes('/tikboz/'));
  // the Google Play package id (com.tikboost.wh.app) is a permanent technical id, not the brand: it cannot change
  const visible = JSON.stringify(DEFAULT_SETTINGS).replace(/com\.tikboost\.wh\.app/g, '');
  assert.ok(!visible.match(/tik\s*boost/i), 'no old brand left in the default settings');
});
