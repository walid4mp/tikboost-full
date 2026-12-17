/**
 * TIKBOZ v2.0 — the app is completely free: no purchase, subscription, top-up, offer, store or payment API is left.
 *  - no route of the real Express app sells or charges anything (the route table itself is inspected)
 *  - every old path answers 410 PAYMENTS_REMOVED (old app versions get a clear answer, nothing is processed)
 *  - the client config, the VIP status and the admin panel carry no price, product, currency or payment method
 *  - free features (VIP granted for free, wheels, points) keep working
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const T = require('./helpers/offline');
const { call } = require('./helpers/http');
const app = require('../src/app');
const publicCtrl = require('../src/controllers/public.controller');
const vipCtrl = require('../src/controllers/vip.controller');
const vip = require('../src/services/vip.service');
const perms = require('../src/middleware/adminPermissions');
const { getSettings } = require('../src/services/appSettings.service');

// "subscribers" (the list of users who hold a free VIP period) is not a sale
const MONEY = /packages?|payments?|billing|purchases?|offers?|subscribe(?!rs)|google-play|paypal|receipt|revenue|checkout|top-?up|refund|invoice|order/i;

/** Every [METHOD, path] of the real Express app (nested routers included). */
function routeTable() {
  const out = [];
  const prefixOf = (layer) => {
    const src = layer.regexp && layer.regexp.source;
    if (!src || src === '^\\/?$' || src === '^\\/?(?=\\/|$)') return '';
    return src.replace(/^\^/, '').replace(/\\\/\?\(\?=\\\/\|\$\)$/, '').replace(/\\\/\?\$$/, '').replace(/\\\//g, '/');
  };
  const walk = (stack, base) => {
    for (const layer of stack || []) {
      if (layer.route) {
        for (const m of Object.keys(layer.route.methods)) out.push([m.toUpperCase(), base + layer.route.path]);
      } else if (layer.name === 'router' && layer.handle && layer.handle.stack) {
        walk(layer.handle.stack, base + prefixOf(layer));
      }
    }
  };
  walk((app._router || app.router).stack, '');
  return out;
}

function listen() {
  return new Promise((resolve) => {
    const server = http.createServer(app).listen(0, '127.0.0.1', () => resolve(server));
  });
}

test.beforeEach(() => T.reset());

test('FREE 1. no route of the app buys, sells, charges or lists anything paid', () => {
  const routes = routeTable();
  assert.ok(routes.length > 50, `the route table was read (${routes.length} routes)`);
  const paid = routes.filter(([, p]) => MONEY.test(p));
  assert.deepEqual(paid, [], `payment routes left: ${JSON.stringify(paid)}`);
});

test('FREE 2. every old purchase / payment path answers 410 PAYMENTS_REMOVED (from a real HTTP request)', async () => {
  const server = await listen();
  const { port } = server.address();
  try {
    const paths = [
      ['GET', '/api/packages'], ['POST', '/api/packages/buy'], ['POST', '/api/packages/abc/purchase'],
      ['POST', '/api/billing/google-play/verify'], ['POST', '/api/billing/google-play/restore'], ['POST', '/api/billing/google-play/rtdn'],
      ['POST', '/api/payments/paypal/webhook'], ['GET', '/api/payments/methods'],
      ['GET', '/api/offers'], ['POST', '/api/offers/x/buy'],
      ['POST', '/api/vip/subscribe'], ['POST', '/api/vip/google-play/verify'], ['GET', '/api/user/purchases'],
    ];
    for (const [method, path] of paths) {
      // eslint-disable-next-line no-await-in-loop
      const r = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { 'content-type': 'application/json' }, body: method === 'POST' ? '{}' : undefined });
      assert.equal(r.status, 410, `${method} ${path}`);
      const body = await r.json(); // eslint-disable-line no-await-in-loop
      assert.equal(body.code, 'PAYMENTS_REMOVED', `${method} ${path}`);
    }
  } finally { server.close(); }
});

test('FREE 3. the client config and the VIP status carry no price, product, currency or payment method', async () => {
  const cfg = await call(publicCtrl.clientConfig, { method: 'GET' });
  assert.equal(cfg.status, 200);
  const c = cfg.body.config;
  assert.equal(c.payments, undefined); assert.equal(c.packages, undefined); assert.equal(c.vip.currency, undefined);
  const json = JSON.stringify(c.vip);
  assert.equal(json.match(/priceCents|productId|discount|currency|offerEndsAt/), null, json);
  const u = await T.fake.user.create({ data: { email: `free-${Date.now()}@example.com`, name: 'Free', password: 'x', referralCode: `F${Date.now()}` } });
  const st = await call(vipCtrl.status, { user: u, method: 'GET' });
  assert.equal(st.status, 200);
  assert.equal(st.body.vipPro.purchasable, false);
  assert.equal(JSON.stringify(st.body).match(/priceCents|productId|discount|currency|canPurchase|autoRenewing/), null);
  const s = await getSettings();
  assert.equal(s.payments, undefined);
  assert.equal(s.achievements.items.some((a) => a.metric === 'purchases_approved'), false, 'no "first purchase" achievement');
});

test('FREE 4. VIP can only be given for free (wheel / admin); a paid kind is refused', async () => {
  const u = await T.fake.user.create({ data: { email: `vip-${Date.now()}@example.com`, name: 'V', password: 'x', referralCode: `V${Date.now()}` } });
  const out = await vip.grant({ userId: u.id, days: 3, kind: 'ADMIN_GRANT', priceCents: 999, note: 'gift', actor: { id: 'admin' } });
  assert.ok(out.user.vipProUntil > new Date());
  const row = T.fake._state().vipSubscription.find((r) => r.userId === u.id);
  assert.equal(row.priceCents, 0, 'a VIP period is always free'); assert.equal(row.status, 'ACTIVE');
  for (const kind of ['PLAY', 'PAID', 'RENEWAL_PAID']) {
    // eslint-disable-next-line no-await-in-loop
    await assert.rejects(vip.grant({ userId: u.id, days: 3, kind, actor: { id: 'admin' } }), (e) => e.statusCode === 410 && e.code === 'PAYMENTS_REMOVED', kind);
  }
});

test('FREE 5. the admin permissions no longer include purchases, packages, offers or payments', () => {
  for (const p of ['purchases', 'packages', 'offers', 'payments']) {
    assert.equal(perms.ALL_PERMISSIONS.includes(p), false, p);
    assert.equal(perms.hasAdminPermission({ role: 'FINANCE', adminPermissions: [p] }, p), false, p);
  }
  assert.equal(perms.hasAdminPermission({ role: 'FINANCE', adminPermissions: [] }, 'points'), true);
});
