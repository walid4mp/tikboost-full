const r = require('express').Router();
const { authRequired } = require('../middleware/auth');
const ctrl = require('../controllers/package.controller');
const billing = require('../controllers/billing.controller');

r.post('/google-play/verify', authRequired, billing.verifyPackageLegacy);
r.get ('/',         ctrl.list);
r.get ('/mine',     authRequired, ctrl.mine);
// v1.8: Google Play Billing only — manual transfer and PayPal were removed
r.post('/buy', billing.removed);
r.post('/paypal/create-order', billing.removed);
r.post('/paypal/capture', billing.removed);

module.exports = r;
