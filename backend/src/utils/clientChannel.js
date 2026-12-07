/**
 * Where the app was installed from (TIKBOZ v1.7). The Flutter build sends `X-TIKBOZ-Channel`:
 *   play   = the Google Play build (AAB): digital goods are sold with Google Play Billing ONLY (Play payments policy)
 *   direct = an independent channel (the APK from the website): other lawful payment methods may be offered
 * A header can be forged, so this is not a security boundary: it keeps the Play build compliant even when an
 * older Play build still shows a manual method. The admin switch payments.playBillingOnly applies to every channel.
 */
const { AppError } = require('./errors');

function clientChannel(req) {
  const v = String((req && req.headers && req.headers['x-tikboz-channel']) || '').trim().toLowerCase();
  return v === 'play' || v === 'direct' ? v : 'unknown';
}

/** Throws when a manual / external payment is not allowed for this request. */
function assertManualPaymentAllowed(req, settings, playOnlyMessage) {
  if (settings && settings.payments && settings.payments.playBillingOnly) {
    throw new AppError(playOnlyMessage || 'الشراء متاح عبر Google Play داخل التطبيق فقط.', 403, 'PLAY_BILLING_ONLY');
  }
  if (clientChannel(req) === 'play') {
    throw new AppError('في نسخة Google Play يتم الشراء عبر Google Play فقط.', 403, 'PLAY_BILLING_REQUIRED');
  }
}

module.exports = { clientChannel, assertManualPaymentAllowed };
