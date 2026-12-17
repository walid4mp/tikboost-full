const r = require('express').Router();
const { authRequired } = require('../middleware/auth');
const ctrl = require('../controllers/vip.controller');

// v2.0: VIP is free (won on the wheels or granted by the team): there is nothing to buy or subscribe to.
// The old purchase paths (/subscribe, /google-play/*) answer 410 PAYMENTS_REMOVED (utils/paymentsRemoved.js).
r.get('/status', authRequired, ctrl.status);
r.post('/rewards/claim', authRequired, ctrl.claimReward);

module.exports = r;
