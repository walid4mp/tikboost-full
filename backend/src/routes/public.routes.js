const r = require('express').Router();
const { authRequired } = require('../middleware/auth');
const ctrl = require('../controllers/public.controller');
const offerCtrl = require('../controllers/offer.controller');

r.get('/config/client', ctrl.clientConfig);
r.get('/app/state', ctrl.appState);
r.get('/offers', offerCtrl.listPublic);
r.get('/offers/personalized', authRequired, offerCtrl.listPersonalized);
r.post('/offers/:id/buy', require('../controllers/billing.controller').removed); // v1.8: offers are bought with Google Play

module.exports = r;
