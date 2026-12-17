// v1.9: tools/play/catalog.json (what is created in Play Console) == what the server sells == what the app shows.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..', '..');
const cat = JSON.parse(fs.readFileSync(path.join(root, 'tools/play/catalog.json'), 'utf8'));
const cents = (usd) => Math.round(Number(usd) * 100);

test('catalog: 16 unique product ids, valid Play ids and USD prices', () => {
  const ids = [...cat.points, ...cat.offers, ...cat.vip].map((p) => p.productId);
  assert.equal(ids.length, 16);
  assert.equal(new Set(ids).size, ids.length, 'no duplicate product id');
  for (const id of ids) assert.match(id, /^[a-z0-9][a-z0-9_.]{0,138}$/, id);
  for (const p of [...cat.points, ...cat.offers, ...cat.vip]) assert.match(String(p.priceUsd), /^\d+\.\d{2}$/, p.productId);
  for (const o of cat.offers) assert.ok(cat.points.some((p) => p.productId === o.packageId), `${o.productId} -> ${o.packageId}`);
  for (const r of cat.retiredPointPackages) assert.ok(!ids.includes(r));
});

test('server default VIP plans are the catalog subscriptions (id, price, duration, bonus)', () => {
  const { DEFAULT_SETTINGS } = require('../src/services/appSettings.service');
  const plans = DEFAULT_SETTINGS.vipPro.plans.filter((p) => p.enabled !== false);
  assert.deepEqual(
    plans.map((p) => [p.key, p.productId, p.priceCents, p.durationDays, p.bonusPerTask]),
    cat.vip.map((v) => [v.productId, v.productId, cents(v.priceUsd), v.durationDays, v.bonusPerTask]),
  );
});

test('v1.9 migration sells exactly the catalog one-time products at the catalog prices', () => {
  const sql = fs.readFileSync(path.join(__dirname, '..', 'prisma/migrations/20261217120000_tikboz_v19_play_catalog/migration.sql'), 'utf8');
  for (const p of [...cat.points, ...cat.offers]) {
    assert.ok(sql.includes(`'${p.productId}'`), `${p.productId} in migration`);
    assert.ok(sql.includes(String(cents(p.priceUsd))), `${p.productId} price ${cents(p.priceUsd)}`);
  }
  for (const v of cat.vip) assert.ok(sql.includes(`"${v.productId}"`), `${v.productId} plan in migration`);
});

test('the app buys with the ids the server gives (no product id hard-coded in the store)', () => {
  const shop = fs.readFileSync(path.join(root, 'flutter-app/lib/screens/shop_screen.dart'), 'utf8');
  const buys = shop.match(/_buy\([^;]*\)/g) || [];
  assert.ok(buys.length >= 4);
  for (const call of buys) {
    for (const p of [...cat.points, ...cat.offers, ...cat.vip]) assert.ok(!call.includes(p.productId), `${p.productId} must come from the server: ${call}`);
  }
  assert.match(shop, /_buyDetails\[productId\]/, 'buys only what Google Play returned');
});
