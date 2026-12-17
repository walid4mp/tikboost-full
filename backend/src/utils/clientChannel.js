/**
 * Where the app was installed from (sent by the Flutter build in `X-TIKBOZ-Channel`: play | direct).
 * Informational only (v2.0: TIKBOZ has no purchases or payments on any channel).
 */
function clientChannel(req) {
  const v = String((req && req.headers && req.headers['x-tikboz-channel']) || '').trim().toLowerCase();
  return v === 'play' || v === 'direct' ? v : 'unknown';
}

module.exports = { clientChannel };
