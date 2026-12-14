/**
 * Where the app was installed from (sent by the Flutter build in `X-TIKBOZ-Channel`: play | direct).
 * v1.8: informational only — every channel pays with Google Play Billing (the manual methods were removed).
 */
function clientChannel(req) {
  const v = String((req && req.headers && req.headers['x-tikboz-channel']) || '').trim().toLowerCase();
  return v === 'play' || v === 'direct' ? v : 'unknown';
}

module.exports = { clientChannel };
