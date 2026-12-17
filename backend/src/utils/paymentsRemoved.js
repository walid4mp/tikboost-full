/**
 * TIKBOZ v2.0 — the app is completely free: every purchase, subscription, payment and store API was removed.
 * Older app versions still call the old paths; they get one clear answer (410 Gone) instead of a 404. Nothing is
 * read, stored or processed here.
 */
const REMOVED_PREFIXES = ['/api/packages', '/api/payments', '/api/billing', '/api/offers'];
const REMOVED_PATHS = [/^\/api\/vip\/(?:subscribe|google-play)(?:\/|$)/, /^\/api\/user\/purchases(?:\/|$)/];

function paymentsRemoved(_req, res) {
  res.status(410).json({
    success: false,
    code: 'PAYMENTS_REMOVED',
    message: 'TIKBOZ أصبح مجانياً بالكامل: لا توجد مشتريات أو اشتراكات أو مدفوعات.',
  });
}

function isRemovedPath(path) {
  const p = String(path || '').split('?')[0];
  return REMOVED_PREFIXES.some((x) => p === x || p.startsWith(`${x}/`)) || REMOVED_PATHS.some((re) => re.test(p));
}

/** Express middleware, mounted before every API route. */
function gate(req, res, next) {
  return isRemovedPath(req.originalUrl) ? paymentsRemoved(req, res) : next();
}

module.exports = { gate, isRemovedPath, paymentsRemoved, REMOVED_PREFIXES };
