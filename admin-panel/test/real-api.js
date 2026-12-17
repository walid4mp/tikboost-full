'use strict';
/**
 * The REAL admin API of «إدارة العجلات» for the browser tests of the admin panel (admin-panel/test/*.test.js).
 *
 * Requests to /api/admin/wheels/* run the PRODUCTION code: the route table backend/src/routes/wheelAdmin.routes.js, the
 * middleware chain that admin.routes.js puts in front of it (authRequired -> requireRole -> requireAdminPermission('wheels');
 * the test checks those lines are still there), the controllers (wheelAdmin + wheelAdminV17), the services (server-side
 * draw, delivery, VIP subscriptions, points ledger, referral levels, idempotency) and the error handler.
 * Only the DATABASE is replaced, by the in-memory Prisma stand-in of the backend tests (backend/test/helpers/fakePrisma.js,
 * loaded by offline.js). The same scenarios run on a real PostgreSQL in backend/test/v17-wheels.postgres.integration.test.js.
 *
 * The fixture is produced by REAL spins of the real engine: while seeding, one prize at a time gets 100 % (so the outcome
 * is known without touching the random generator), then the final odds are set. No result is written by hand.
 * The rest of the panel (dashboard, users …) gets empty, truthful answers. No secrets, no network.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const Module = require('module');

const BACK = path.join(__dirname, '..', '..', 'backend');
const SRC = path.join(BACK, 'src');
const T = require(path.join(BACK, 'test', 'helpers', 'offline.js')); // first: in-memory DB + stand-ins of missing packages

/* ---- a tiny Router with the path syntax Express 4 uses in the route file (':name', ':name(a|b)', literal dots) ---- */
function compile(p) {
  const keys = []; let src = ''; let i = 0;
  while (i < p.length) {
    if (p[i] === ':') {
      let j = i + 1; while (j < p.length && /\w/.test(p[j])) j += 1;
      keys.push(p.slice(i + 1, j));
      if (p[j] === '(') { let depth = 0; let k = j; for (; k < p.length; k += 1) { if (p[k] === '(') depth += 1; else if (p[k] === ')') { depth -= 1; if (!depth) break; } } src += '(' + p.slice(j + 1, k) + ')'; i = k + 1; } else { src += '([^/]+)'; i = j; }
    } else { src += p[i].replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); i += 1; }
  }
  return { re: new RegExp('^' + src + '/?$', 'i'), keys };
}
function miniRouter() {
  const routes = [];
  const add = (method) => function addRoute(p, ...hs) { const c = compile(p); routes.push({ method, re: c.re, keys: c.keys, handlers: hs.flat() }); return this; };
  return { routes, get: add('GET'), post: add('POST'), put: add('PUT'), patch: add('PATCH'), delete: add('DELETE'), use() { throw new Error('router.use is not used by wheelAdmin.routes.js'); } };
}
const prevLoad = Module._load;
Module._load = function load(request, parent, isMain) {
  if (request === 'express' && parent && parent.filename.startsWith(path.join(SRC, 'routes'))) return { Router: miniRouter };
  return prevLoad.call(this, request, parent, isMain);
};

const wheelRoutes = require(path.join(SRC, 'routes', 'wheelAdmin.routes.js'));
const { authRequired, requireRole } = require(path.join(SRC, 'middleware', 'auth.js'));
const { requireAdminPermission } = require(path.join(SRC, 'middleware', 'adminPermissions.js'));
const { errorHandler } = require(path.join(SRC, 'middleware', 'error.js'));
const { AppError } = require(path.join(SRC, 'utils', 'errors.js'));
const { signAccess } = require(path.join(SRC, 'utils', 'jwt.js'));
const lucky = require(path.join(SRC, 'services', 'luckyWheel.service.js'));
const rw = require(path.join(SRC, 'services', 'referralWheel.service.js'));
const { updateSettings } = require(path.join(SRC, 'services', 'appSettings.service.js'));
const adminV16 = require(path.join(SRC, 'controllers', 'adminV16.controller.js')); // GET /api/admin/me (role + effective permissions)

// exactly what admin.routes.js does in front of the wheels router (asserted by the test against the file)
const PREFIX = [authRequired, requireRole('MODERATOR', 'FINANCE', 'ADMIN', 'SUPER_ADMIN'), requireAdminPermission('wheels')];
const ROOT = path.join(__dirname, '..');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.ico': 'image/x-icon' };
const V2 = new Set(['wheel-v2']);
const XSS_NAME = '<img src=x onerror="window.__xss=1">';

let seq = 0;
const rid = () => `ui-${Date.now().toString(36)}-${(seq += 1)}-${Math.random().toString(36).slice(2, 8)}`;
const rows = (m) => T.fake._state()[m];

async function mkUser(over = {}) {
  seq += 1;
  return T.fake.user.create({ data: { email: `user${seq}@example.test`, name: `مستخدم ${seq}`, password: 'x', referralCode: `UI${seq}X`, deviceId: `ui-device-${seq}`.padEnd(40, 'x'), emailVerified: true, ...over } });
}
const prizeModel = (wheel) => (wheel === 'REFERRAL' ? T.fake.referralWheelPrize : T.fake.wheelPrize);
const mkPrize = (wheel, data) => prizeModel(wheel).create({ data: { color: '#7C3AED', isActive: true, weight: 0, ...data } });
async function setOdds(wheel, pairs) {
  const all = await prizeModel(wheel).findMany({});
  for (const p of all) {
    const hit = pairs.find(([x]) => x.id === p.id);
    await prizeModel(wheel).update({ where: { id: p.id }, data: { weight: hit ? hit[1] : 0 } }); // eslint-disable-line no-await-in-loop
  }
}
const only = (wheel, prize) => setOdds(wheel, [[prize, 10000]]);

/** A realistic panel state, produced by the real services. Returns the handles the tests assert on. */
async function seed() {
  T.reset(); seq = 0;
  const F = { users: [], prizes: {}, refPrizes: {} };
  F.owner = await mkUser({ name: 'Owner', email: 'owner@example.test', role: 'SUPER_ADMIN' });
  for (let i = 1; i <= 30; i += 1) F.users.push(await mkUser(i === 3 ? { name: XSS_NAME } : {})); // eslint-disable-line no-await-in-loop
  await updateSettings({ vipPro: { enabled: true } });
  // ---- lucky wheel: every kind of prize, two of them VIP offers
  await lucky.saveConfig({ enabled: true, dailySpinsLimit: 1, periodHours: 24, maxExtraSpinsPerDay: 3, confettiThreshold: 250 });
  const P = F.prizes;
  P.pts = await mkPrize('LUCKY', { label: '50 نقطة', type: 'POINTS', points: 50n, color: '#ff3b5c', sortOrder: 1 });
  P.vip = await mkPrize('LUCKY', { label: 'VIP 7 أيام', type: 'VIP_DAYS', vipDays: 7, existingVipPolicy: 'ADD_TO_END', color: '#f5b300', sortOrder: 2, isOffer: true, icon: '👑' });
  P.disc = await mkPrize('LUCKY', { label: 'خصم 20% على VIP', type: 'VIP_DISCOUNT', discountPct: 20, rewardValidDays: 30, color: '#2d7bff', sortOrder: 3, isOffer: true });
  P.gift = await mkPrize('LUCKY', { label: 'إطار ذهبي', type: 'CUSTOM', giftText: 'إطار ذهبي لصورة الملف داخل التطبيق', color: '#22c55e', sortOrder: 4 });
  P.none = await mkPrize('LUCKY', { label: 'حظ أوفر', type: 'NOTHING', color: '#555555', sortOrder: 5 });
  const spinLucky = async (from, to) => { for (let i = from; i <= to; i += 1) await lucky.spin(F.users[i - 1].id, { requestId: rid(), features: V2 }); }; // eslint-disable-line no-await-in-loop
  await only('LUCKY', P.pts); await spinLucky(1, 20);   // 20 × 50 points
  await only('LUCKY', P.vip); await spinLucky(21, 22);  // 2 real VIP subscriptions
  await only('LUCKY', P.gift); await spinLucky(23, 24); // 2 custom gifts waiting for delivery
  await only('LUCKY', P.disc); await spinLucky(25, 25); // 1 active VIP discount
  await only('LUCKY', P.none); await spinLucky(26, 26); // "better luck": nothing delivered
  await setOdds('LUCKY', [[P.pts, 7000], [P.vip, 500], [P.disc, 500], [P.gift, 500], [P.none, 1500]]);
  // ---- referral wheel: its own prizes and levels 3 -> 1, 5 -> 1, 10 -> 3, 20 -> 5 (repeating)
  const RP = F.refPrizes;
  RP.ten = await mkPrize('REFERRAL', { label: '10 نقاط', type: 'POINTS', points: 10n, sortOrder: 1, color: '#22c55e' });
  RP.hundred = await mkPrize('REFERRAL', { label: '100 نقطة', type: 'POINTS', points: 100n, sortOrder: 2, color: '#2d7bff' });
  RP.vip3 = await mkPrize('REFERRAL', { label: 'VIP 3 أيام', type: 'VIP_DAYS', vipDays: 3, existingVipPolicy: 'ADD_TO_END', sortOrder: 3, color: '#f5b300' });
  rw._resetCacheForTests();
  await rw.saveConfig({ enabled: true, title: 'عجلة الإحالات', schedule: { type: 'ALWAYS' }, participation: { levels: [{ referrals: 3, spins: 1 }, { referrals: 5, spins: 1 }, { referrals: 10, spins: 3 }, { referrals: 20, spins: 5 }], repeat: true, keepUnusedSpins: true } });
  F.inviter = F.users[0];
  for (let i = 0; i < 12; i += 1) { // 12 real qualified referrals => 1 + 1 + 3 = 5 participations, 2 referrals toward the next level
    const f = await mkUser({ referredById: F.inviter.id }); // eslint-disable-line no-await-in-loop
    await T.fake.referralInvite.create({ data: { referrerId: F.inviter.id, refereeId: f.id, status: 'QUALIFIED', qualifiedAt: new Date() } }); // eslint-disable-line no-await-in-loop
  }
  for (let i = 0; i < 2; i += 1) { // two invites still waiting (the invitee has not confirmed the e-mail)
    const f = await mkUser({ referredById: F.users[1].id, emailVerified: false }); // eslint-disable-line no-await-in-loop
    await T.fake.referralInvite.create({ data: { referrerId: F.users[1].id, refereeId: f.id, status: 'PENDING' } }); // eslint-disable-line no-await-in-loop
  }
  await only('REFERRAL', RP.hundred);
  for (let i = 0; i < 2; i += 1) await rw.spin(F.inviter.id, rid(), Date.now(), V2); // eslint-disable-line no-await-in-loop
  await setOdds('REFERRAL', [[RP.ten, 6000], [RP.hundred, 3000], [RP.vip3, 1000]]);
  return F;
}

function createReal() {
  const st = { calls: [], failNext: null, dropNext: null, F: null, tokens: new Map() };
  async function tokenFor({ role = 'SUPER_ADMIN', adminPermissions = null, name = 'Owner', email = null } = {}) {
    let u = role === 'SUPER_ADMIN' && !email ? st.F.owner : null;
    if (!u) u = await mkUser({ name, email: email || `${role.toLowerCase()}${seq + 1}@example.test`, role, adminPermissions });
    const token = signAccess({ sub: u.id, role: u.role, tv: u.sessionVersion || 0 });
    return { user: u, token, me: { name: u.name, role: u.role, email: u.email, adminPermissions: Array.isArray(adminPermissions) ? adminPermissions : [] } };
  }

  function adapt(nodeReq, nodeRes, url, body) {
    const headers = {}; for (const [k, v] of Object.entries(nodeReq.headers)) headers[k.toLowerCase()] = v;
    const req = { method: nodeReq.method, url: nodeReq.url, originalUrl: nodeReq.url, path: url.pathname, query: Object.fromEntries(url.searchParams), params: {}, body, headers, cookies: {}, ip: '127.0.0.1', socket: {}, get: (n) => headers[String(n).toLowerCase()] };
    const res = {
      statusCode: 200, finished: false, onEnd: null, h: {},
      status(c) { this.statusCode = c; return this; },
      setHeader(k, v) { this.h[String(k).toLowerCase()] = v; return this; },
      set(k, v) { return this.setHeader(k, v); },
      getHeader(k) { return this.h[String(k).toLowerCase()]; },
      cookie() { return this; }, clearCookie() { return this; },
      json(b) { if (!this.h['content-type']) this.h['content-type'] = 'application/json; charset=utf-8'; return this.send(JSON.stringify(b)); },
      send(b) {
        if (this.finished) return this; this.finished = true;
        // a network cut: the server did the work, the answer never arrives. It lasts until the test clears it, because a
        // browser silently re-sends a request whose kept-alive connection died before any answer (Chromium does).
        const drop = st.dropNext && url.pathname.startsWith('/api' + st.dropNext.prefix) && req.method === st.dropNext.method;
        if (drop) { st.dropNext.hits = (st.dropNext.hits || 0) + 1; nodeRes.destroy(); }
        else { if (!this.h['content-type']) this.h['content-type'] = 'text/plain; charset=utf-8'; nodeRes.writeHead(this.statusCode, this.h); nodeRes.end(typeof b === 'string' || Buffer.isBuffer(b) ? b : JSON.stringify(b)); }
        if (this.onEnd) this.onEnd(); return this;
      },
    };
    return { req, res };
  }

  async function runChain(handlers, req, res) {
    for (const fn of handlers) {
      let err = null; let nextCalled = false;
      await new Promise((resolve) => { // eslint-disable-line no-await-in-loop
        let settled = false; const fin = () => { if (!settled) { settled = true; resolve(); } };
        res.onEnd = fin;
        const next = (e) => { nextCalled = true; err = e || null; fin(); };
        try { const out = fn(req, res, next); if (out && typeof out.then === 'function') out.then(() => { if (res.finished) fin(); }, (e) => { err = e; nextCalled = true; fin(); }); else if (res.finished) fin(); } catch (e) { err = e; nextCalled = true; fin(); }
      });
      if (err) { if (!res.finished) errorHandler(err, req, res, () => {}); return; }
      if (res.finished || !nextCalled) return;
    }
  }

  const server = http.createServer((nodeReq, nodeRes) => {
    const url = new URL(nodeReq.url, 'http://x'); let raw = '';
    nodeReq.on('data', (c) => { raw += c; });
    nodeReq.on('end', async () => {
      if (!url.pathname.startsWith('/api/')) {
        const rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1));
        const f = path.join(ROOT, rel);
        if (!f.startsWith(ROOT + path.sep) || rel.startsWith('test') || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { nodeRes.writeHead(404); return nodeRes.end('not found'); }
        nodeRes.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'no-store' }); return nodeRes.end(fs.readFileSync(f));
      }
      let body = {}; try { body = raw ? JSON.parse(raw) : {}; } catch (e) { nodeRes.writeHead(400, { 'Content-Type': 'application/json' }); return nodeRes.end('{"success":false,"message":"bad json"}'); }
      const p = url.pathname.slice(4);
      st.calls.push({ method: nodeReq.method, path: p, query: Object.fromEntries(url.searchParams), body, authed: /^Bearer \S+/.test(nodeReq.headers.authorization || '') });
      const { req, res } = adapt(nodeReq, nodeRes, url, body);
      try {
        if (st.failNext && p.startsWith(st.failNext.prefix)) { const f = st.failNext; st.failNext = null; return res.status(f.status).json({ success: false, message: f.message }); }
        if (p.startsWith('/admin/wheels/') || p === '/admin/wheels') {
          const sub = p.slice('/admin/wheels'.length) || '/';
          const route = wheelRoutes.routes.find((r) => r.method === req.method && r.re.test(sub));
          if (!route) return runChain([...PREFIX, (_q, _s, next) => next(new AppError('Not found', 404))], req, res);
          const m = route.re.exec(sub); route.keys.forEach((k, i) => { req.params[k] = decodeURIComponent(m[i + 1]); });
          return await runChain([...PREFIX, ...route.handlers], req, res);
        }
        // the panel asks the server who the admin is and what it may do (the real handler, behind the same chain)
        if (req.method === 'GET' && p === '/admin/me') return await runChain([PREFIX[0], PREFIX[1], adminV16.me], req, res);
        // the rest of the panel: empty, truthful answers (this harness is about «إدارة العجلات»)
        if (req.method === 'GET' && p === '/admin/stats') return res.json({ success: true, stats: { users: 0, activeUsers: { day: 0, days7: 0, days30: 0 }, payingUsers: 0, revenueCents: 0, purchases: { period: 0, pending: 0 } } });
        if (req.method === 'GET' && p === '/admin/stats/chart') return res.json({ success: true, series: [] });
        if (req.method === 'GET' && /^\/admin\//.test(p)) return res.json({ success: true, items: [], total: 0 });
        return res.status(404).json({ success: false, message: 'not found' });
      } catch (e) { if (!res.finished) errorHandler(e, req, res, () => {}); }
      return undefined;
    });
  });

  return {
    state: st, rows, T, V2, XSS_NAME, rid,
    async start() { st.F = await seed(); return st.F; },
    tokenFor,
    listen: () => new Promise((r) => server.listen(0, '127.0.0.1', () => r('http://127.0.0.1:' + server.address().port))),
    close: () => new Promise((r) => { if (server.closeAllConnections) server.closeAllConnections(); server.close(() => r()); }),
    calls: (method, re) => st.calls.filter((c) => (!method || c.method === method) && (!re || re.test(c.path))),
  };
}

module.exports = { createReal, compile };
