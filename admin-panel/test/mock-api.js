'use strict';
/**
 * A stand-in for the TIKBOZ API, used ONLY by the browser tests of the admin panel (admin-panel/test/*.test.js).
 *
 * It serves the real, unmodified files of admin-panel/ and implements the CONTRACT of /api/admin/wheels/* and
 * /api/admin/wheel/prizes exactly as backend/src/controllers/wheelAdmin.controller.js + admin.controller.js answer it
 * (same paths, same field names, same error shape and validation messages). The validation of the referral config and
 * the chance computation use the REAL backend module `wheelEngine.js` (pure, no database), so the schedule rules the
 * panel talks to are the production ones.
 *
 * What this proves: the panel renders what the contract returns, sends the payloads the contract expects and shows the
 * server's errors. What it does NOT prove: that the real Express/Prisma backend answers like this — that is covered by
 * backend/test/wheels-flow.test.js (controllers on an in-memory Prisma stand-in). No real data, no secrets.
 */
const http = require('http'), fs = require('fs'), path = require('path');
const E = require('../../backend/src/services/wheelEngine');

const ROOT = path.join(__dirname, '..');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json' };
const TOKEN = 'test-admin-token';

function createMock({ role = 'SUPER_ADMIN' } = {}) {
  let seq = 100; const id = (p) => p + (++seq);
  const st = {
    role, calls: [], failNext: null, xssName: '<img src=x onerror="window.__xss=1">',
    main: { enabled: true, startsAt: null, endsAt: null, dailySpinsLimit: 1, periodHours: 24, maxTotalSpinsPerUser: 0, maxExtraSpinsPerDay: 3, confettiThreshold: 250 },
    mainPrizes: [
      { id: 'mp1', label: '50 نقطة', type: 'POINTS', points: '50', weight: 75, color: '#ff3b5c', isActive: true, giftText: null, sortOrder: 1 },
      { id: 'mp2', label: 'بطاقة هدية', type: 'GIFT', points: '0', weight: 25, color: '#22c55e', isActive: true, giftText: 'قسيمة 5$', sortOrder: 2 },
    ],
    ref: null, refPrizes: [], spinned: new Set(['mp1']),
    users: [], mainSpins: [], refSpins: [], invites: [], awards: [],
  };
  st.ref = E.normalizeReferralConfig({ title: 'عجلة الإحالة', requiredInvites: 100 }, {});
  for (let i = 1; i <= 60; i++) st.users.push({ id: 'u' + i, name: i === 3 ? st.xssName : 'مستخدم ' + i, email: 'user' + i + '@example.test' });
  for (let i = 1; i <= 60; i++) { const u = st.users[(i - 1) % 50]; st.mainSpins.push(   // 60 spins by 50 users: participants != spins
   { id: 's' + i, userId: u.id, name: u.name, email: u.email, prize: i % 4 ? '50 نقطة' : 'بطاقة هدية', prizeType: i % 4 ? 'POINTS' : 'GIFT', giftText: null, points: i % 4 ? '50' : '0', isExtraSpin: i % 10 === 0, createdAt: new Date(Date.UTC(2026, 11, 1, 12, 0) - i * 3600e3).toISOString() }); }
  for (let i = 1; i <= 7; i++) st.invites.push({ id: 'inv' + i, status: i % 3 === 0 ? 'PENDING' : 'QUALIFIED', rejectReason: null, isLegacy: i === 7, qualifiedAt: null, createdAt: new Date(Date.UTC(2026, 11, 2) - i * 86400e3).toISOString(), referrer: { id: 'u1', name: st.users[0].name, email: st.users[0].email }, referee: { id: 'u' + (i + 10), name: st.users[i + 9].name, email: st.users[i + 9].email, emailVerified: i % 3 !== 0 } });

  const chance = (items) => { const act = items.filter((i) => i.isActive); const pct = E.chancePcts(act); const m = new Map(act.map((a, i) => [a.id, pct[i]])); return items.map((i) => ({ ...i, chancePct: m.get(i.id) ?? 0 })); };
  const bad = (msg, status = 400, code) => Object.assign(new Error(msg), { status, code });
  const intIn = (v, d, lo, hi) => { const n = Math.floor(Number(v)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
  const isoIn = (v, name) => { if (v == null || v === '') return null; const t = Date.parse(v); if (!Number.isFinite(t)) throw bad(name + ': تاريخ غير صالح'); return new Date(t).toISOString(); };
  const page = (q, rows) => { const p = Math.max(1, parseInt(q.get('page'), 10) || 1), size = Math.min(200, Math.max(1, parseInt(q.get('pageSize'), 10) || 50)); return { items: rows.slice((p - 1) * size, p * size), total: rows.length, page: p, pageSize: size }; };
  const byQ = (rows, q) => { const s = (q.get('q') || '').toLowerCase(); return s ? rows.filter((r) => (r.name + ' ' + r.email + ' ' + r.userId).toLowerCase().includes(s)) : rows; };
  const byDate = (rows, q) => { const f = q.get('from') && Date.parse(q.get('from')), t = q.get('to') && Date.parse(q.get('to')); return rows.filter((r) => (!f || Date.parse(r.createdAt) >= f) && (!t || Date.parse(r.createdAt) <= t)); };
  const prizeIn = (b, partial) => {
    const d = {};
    if (!partial || b.label !== undefined) { const l = String(b.label || '').trim(); if (!l) throw bad('اسم الجائزة مطلوب.'); d.label = l.slice(0, 80); }
    if (!partial || b.points !== undefined) d.points = String(Math.max(0, Math.floor(Number(b.points) || 0)));
    if (!partial || b.type !== undefined) { const t = String(b.type || 'POINTS').toUpperCase(); if (!['POINTS', 'GIFT', 'NOTHING'].includes(t)) throw bad('نوع الجائزة غير صالح.'); d.type = t; }
    if (b.giftText !== undefined) d.giftText = String(b.giftText || '').trim().slice(0, 200) || null;
    if (!partial || b.weight !== undefined) { const w = Math.floor(Number(b.weight)); if (!(w >= 0 && w <= 100000)) throw bad('الوزن غير صالح.'); d.weight = w; }
    if (b.color !== undefined) { if (!/^#[0-9a-fA-F]{6}$/.test(String(b.color))) throw bad('اللون غير صالح.'); d.color = String(b.color); }
    if (b.isActive !== undefined) d.isActive = !!b.isActive;
    return d;
  };
  const crud = (list, base, extra) => ({
    list: () => ({ items: chance(list()) }),
    create: (b) => { const d = prizeIn(b, false); const p = { id: id(base), color: '#7c4dff', isActive: true, giftText: null, sortOrder: list().length + 1, ...d }; list().push(p); return { prize: p }; },
    update: (pid, b) => { const p = list().find((x) => x.id === pid); if (!p) throw bad('غير موجود', 404); Object.assign(p, prizeIn(b, true)); return { prize: p }; },
    del: (pid) => { const i = list().findIndex((x) => x.id === pid); if (i < 0) throw bad('غير موجود', 404); const used = st.spinned.has(pid); if (used) list()[i].isActive = false; else list().splice(i, 1); return { softDeleted: used }; },
    ...extra,
  });
  const mainP = crud(() => st.mainPrizes, 'mp'), refP = crud(() => st.refPrizes, 'rp');

  function leaderboard() {
    const c = st.ref.leaderboard; const counts = new Map();
    for (const i of st.invites) if (i.status === 'QUALIFIED') counts.set(i.referrer.id, (counts.get(i.referrer.id) || 0) + 1);
    return { periodStart: c.periodStart, periodEnd: c.periodEnd, entries: [...counts].map(([uid, n], k) => ({ rank: k + 1, userId: uid, name: st.users.find((u) => u.id === uid).name, email: st.users.find((u) => u.id === uid).email, invites: n })) };
  }
  const topStats = (rows, keyFn) => { const m = new Map(); for (const r of rows) { const k = keyFn(r); const c = m.get(k) || { spins: 0, points: 0 }; c.spins++; c.points += Number(r.points); m.set(k, c); } return m; };
  function stats(rows, ref) {
    const per = topStats(rows, (r) => r.userId), pr = topStats(rows, (r) => r.prize);
    const out = { participants: per.size, totalSpins: rows.length, totalPointsDistributed: String(rows.reduce((s, r) => s + Number(r.points), 0)),
      perUser: [...per].map(([uid, c]) => ({ userId: uid, name: st.users.find((u) => u.id === uid).name, email: st.users.find((u) => u.id === uid).email, spins: c.spins, points: String(c.points) })),
      topPrizes: [...pr].map(([label, c]) => ({ label, wins: c.spins, points: String(c.points) })) };
    if (ref) Object.assign(out, { totalInvitesConsumed: 0, invites: { PENDING: st.invites.filter((i) => i.status === 'PENDING').length, QUALIFIED: st.invites.filter((i) => i.status === 'QUALIFIED').length, REJECTED: st.invites.filter((i) => i.status === 'REJECTED').length } });
    return out;
  }
  const csv = (rows) => '﻿id,userId,name,email,prize,points\r\n' + rows.map((r) => [r.id, r.userId, r.name, r.email, r.prize, r.points].join(',')).join('\r\n') + '\r\n';

  // [method, regex, handler(match, body, query) -> object | {__csv}]
  const R = [
    ['GET', /^\/admin\/wheels\/overview$/, () => {
      const rv = E.scheduleState(st.ref, Date.now()); const iso = (v) => (v == null ? null : new Date(v).toISOString());
      return { main: { state: !st.main.enabled ? 'DISABLED' : st.main.startsAt && Date.now() < Date.parse(st.main.startsAt) ? 'NOT_STARTED' : st.main.endsAt && Date.now() >= Date.parse(st.main.endsAt) ? 'ENDED' : 'OPEN', enabled: st.main.enabled, startsAt: st.main.startsAt, endsAt: st.main.endsAt, participants: new Set(st.mainSpins.map((s) => s.userId)).size, totalSpins: st.mainSpins.length, totalPointsDistributed: String(st.mainSpins.reduce((s, r) => s + Number(r.points), 0)) },
        referral: { state: rv.state, enabled: st.ref.enabled, label: E.scheduleLabel(st.ref.schedule), nextOpenAt: iso(rv.nextOpenAt), closesAt: iso(rv.closesAt), requiredInvites: st.ref.requiredInvites, participants: 0, totalSpins: 0, totalPointsDistributed: '0' } };
    }],
    ['GET', /^\/admin\/wheels\/main\/config$/, () => ({ config: st.main, ...st.main })],
    ['PUT', /^\/admin\/wheels\/main\/config$/, (m, b) => {
      const src = { ...st.main, ...b };
      const cfg = { enabled: typeof src.enabled === 'boolean' ? src.enabled : true, startsAt: isoIn(src.startsAt, 'startsAt'), endsAt: isoIn(src.endsAt, 'endsAt'), dailySpinsLimit: intIn(src.dailySpinsLimit, 1, 1, 100), periodHours: intIn(src.periodHours, 24, 1, 24 * 90), maxTotalSpinsPerUser: intIn(src.maxTotalSpinsPerUser, 0, 0, 1000000), maxExtraSpinsPerDay: intIn(src.maxExtraSpinsPerDay, 3, 0, 100), confettiThreshold: intIn(src.confettiThreshold, 250, 0, 1000000000) };
      if (cfg.startsAt && cfg.endsAt && Date.parse(cfg.endsAt) <= Date.parse(cfg.startsAt)) throw bad('نهاية الفعالية يجب أن تكون بعد بدايتها', 400, 'CONFIG_INVALID');
      st.main = cfg; return { config: cfg, ...cfg };
    }],
    ['GET', /^\/admin\/wheels\/main\/spins$/, (m, b, q) => page(q, byDate(byQ(st.mainSpins, q), q))],
    ['GET', /^\/admin\/wheels\/main\/stats$/, () => stats(st.mainSpins, false)],
    ['GET', /^\/admin\/wheels\/main\/export\.csv$/, (m, b, q) => ({ __csv: csv(byDate(st.mainSpins, q)) })],
    ['GET', /^\/admin\/wheel\/prizes$/, () => mainP.list()],
    ['POST', /^\/admin\/wheel\/prizes$/, (m, b) => mainP.create(b)],
    ['PUT', /^\/admin\/wheel\/prizes\/([^/]+)$/, (m, b) => mainP.update(m[1], b)],
    ['DELETE', /^\/admin\/wheel\/prizes\/([^/]+)$/, (m) => mainP.del(m[1])],
    ['GET', /^\/admin\/wheels\/referral\/config$/, () => ({ config: st.ref, ...st.ref, activePrizes: st.refPrizes.filter((p) => p.isActive).length, scheduleLabel: E.scheduleLabel(st.ref.schedule) })],
    ['PUT', /^\/admin\/wheels\/referral\/config$/, (m, b) => {
      if (b && b.enabled === true && !st.refPrizes.some((p) => p.isActive)) throw bad('أضف جائزة مفعّلة واحدة على الأقل قبل تشغيل عجلة الإحالة.', 400, 'NO_PRIZES');
      let after; try { after = E.normalizeReferralConfig(b || {}, st.ref); } catch (e) { throw bad(e.message, 400, 'CONFIG_INVALID'); }
      st.ref = after; return { config: after, ...after, scheduleLabel: E.scheduleLabel(after.schedule) };
    }],
    ['GET', /^\/admin\/wheels\/referral\/prizes$/, () => ({ ...refP.list(), totalWeight: st.refPrizes.filter((p) => p.isActive).reduce((s, p) => s + p.weight, 0) })],
    ['POST', /^\/admin\/wheels\/referral\/prizes$/, (m, b) => refP.create(b)],
    ['PUT', /^\/admin\/wheels\/referral\/prizes\/([^/]+)$/, (m, b) => refP.update(m[1], b)],
    ['DELETE', /^\/admin\/wheels\/referral\/prizes\/([^/]+)$/, (m) => refP.del(m[1])],
    ['GET', /^\/admin\/wheels\/referral\/spins$/, (m, b, q) => page(q, byDate(byQ(st.refSpins, q), q))],
    ['GET', /^\/admin\/wheels\/referral\/stats$/, () => stats(st.refSpins, true)],
    ['GET', /^\/admin\/wheels\/referral\/leaderboard$/, () => leaderboard()],
    ['GET', /^\/admin\/wheels\/referral\/invites$/, (m, b, q) => page(q, st.invites.filter((i) => !q.get('status') || i.status === q.get('status')))],
    ['POST', /^\/admin\/wheels\/referral\/invites\/([^/]+)\/reject$/, (m, b) => {
      const reason = String((b || {}).reason || '').trim().slice(0, 120); if (!reason) throw bad('سبب الرفض مطلوب.', 400, 'REASON_REQUIRED');
      const inv = st.invites.find((i) => i.id === m[1] && ['PENDING', 'QUALIFIED'].includes(i.status)); if (!inv) throw bad('الدعوة غير موجودة أو مرفوضة مسبقاً.', 404, 'INVITE_NOT_FOUND');
      inv.status = 'REJECTED'; inv.rejectReason = reason; return {};
    }],
    ['GET', /^\/admin\/wheels\/referral\/awards$/, (m, b, q) => page(q, st.awards)],
    ['GET', /^\/admin\/wheels\/referral\/export\.csv$/, (m, b, q) => ({ __csv: csv(byDate(st.refSpins, q)) })],
    // the rest of the panel (dashboard etc.): empty, truthful answers
    ['GET', /^\/admin\/stats$/, () => ({ stats: { users: 0, activeUsers: { day: 0, days7: 0, days30: 0 }, payingUsers: 0, revenueCents: 0, purchases: { period: 0, pending: 0 } } })],
    ['GET', /^\/admin\/stats\/chart$/, () => ({ series: [] })],
    ['GET', /^\/admin\/stats\/top-users$/, () => ({ items: [] })],
    ['GET', /^\/admin\/.*$/, () => ({ items: [], total: 0 })],
  ];

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x'); let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      if (!url.pathname.startsWith('/api/')) {
        const rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1));
        const f = path.join(ROOT, rel);
        if (!f.startsWith(ROOT + path.sep) || rel.startsWith('test') || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end('not found'); }
        res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'no-store' }); return res.end(fs.readFileSync(f));
      }
      const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(obj)); };
      const p = url.pathname.slice(4); let body = {}; try { body = raw ? JSON.parse(raw) : {}; } catch (e) { return send(400, { success: false, message: 'bad json' }); }
      const authed = req.headers.authorization === 'Bearer ' + TOKEN;
      st.calls.push({ method: req.method, path: p, query: Object.fromEntries(url.searchParams), body, authed });
      if (!authed) return send(401, { success: false, message: 'غير مصرح' });
      if (p.startsWith('/admin/wheel') && !['SUPER_ADMIN', 'ADMIN'].includes(st.role)) return send(403, { success: false, message: 'لا تملك صلاحية العجلات والمسابقات' });
      if (st.failNext && p.startsWith(st.failNext.prefix)) { const f = st.failNext; st.failNext = null; return send(f.status, { success: false, message: f.message }); }
      for (const [m, re, fn] of R) {
        if (m !== req.method) continue; const mm = re.exec(p); if (!mm) continue;
        try {
          const out = fn(mm, body, url.searchParams);
          if (out && out.__csv !== undefined) { res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="export.csv"' }); return res.end(out.__csv); }
          return send(200, { success: true, ...out });
        } catch (e) { return send(e.status || 500, { success: false, message: e.message, code: e.code }); }
      }
      send(404, { success: false, message: 'not found' });
    });
  });
  return {
    state: st, TOKEN, server,
    listen: () => new Promise((r) => server.listen(0, '127.0.0.1', () => r('http://127.0.0.1:' + server.address().port))),
    close: () => new Promise((r) => { server.closeAllConnections && server.closeAllConnections(); server.close(() => r()); }),
    calls: (method, re) => st.calls.filter((c) => (!method || c.method === method) && (!re || re.test(c.path))),
  };
}

module.exports = { createMock, TOKEN };
