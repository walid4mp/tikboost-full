/** Calls an Express-style handler/middleware chain with a fake req/res (no HTTP server needed). */
function mockRes() {
  const res = { statusCode: 200, body: undefined, cookies: {}, headers: {} };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  res.send = (b) => { res.body = b; return res; };
  res.cookie = (k, v) => { res.cookies[k] = v; return res; };
  res.clearCookie = (k) => { delete res.cookies[k]; return res; };
  res.setHeader = (k, v) => { res.headers[k] = v; return res; };
  res.set = (k, v) => { res.headers[k] = v; return res; };
  return res;
}

/** Runs handlers in order like Express; resolves {status, body} or {status, body:{success:false, code, message, data}} on error. */
async function call(handlers, { body = {}, query = {}, params = {}, user = null, token = null, ip = '203.0.113.7', originalUrl = '/api/test', method = 'POST', headers = {} } = {}) {
  const { errorHandler } = require('../../src/middleware/error');
  const lower = Object.fromEntries(Object.entries(headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
  const req = { body, query, params, user, ip, originalUrl, method, path: originalUrl.split('?')[0], headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...lower }, cookies: {}, socket: {} };
  const res = mockRes();
  const list = Array.isArray(handlers) ? handlers : [handlers];
  for (const h of list) {
    let err = null; let nextCalled = false;
    await new Promise((resolve) => {
      let settled = false;
      const done = () => { if (!settled) { settled = true; resolve(); } };
      const next = (e) => { err = e || null; nextCalled = true; done(); };
      Promise.resolve(h(req, res, next)).then(() => { if (res.body !== undefined) done(); else if (!nextCalled) setTimeout(done, 0); }).catch((e) => { err = e; done(); });
    });
    if (err) { errorHandler(err, req, res, () => {}); return { status: res.statusCode, body: res.body, res }; }
    if (res.body !== undefined) break;
  }
  return { status: res.statusCode, body: res.body, res, req };
}
module.exports = { call, mockRes };
