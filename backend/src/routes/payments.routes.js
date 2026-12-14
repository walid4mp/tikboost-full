const r = require('express').Router();
const billing = require('../controllers/billing.controller');

// v1.8: PayPal was removed (Google Play Billing only). Google Play notifications: /api/billing/google-play/rtdn
r.post('/paypal/webhook', billing.removed);
r.post('/google-play/rtdn', billing.rtdn);

module.exports = r;
