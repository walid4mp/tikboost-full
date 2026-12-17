const r = require('express').Router();
const { authRequired } = require('../middleware/auth');
const ctrl = require('../controllers/public.controller');
const offerCtrl = require('../controllers/offer.controller');

r.get('/config/client', ctrl.clientConfig);
r.get('/app/state', ctrl.appState);
r.get('/offers', offerCtrl.listPublic);
// v1.10: published prize odds (Google Play: chance-based rewards must disclose odds)
r.get('/odds', require('../controllers/odds.controller').publicJson);
r.get('/odds/me', authRequired, require('../controllers/odds.controller').mine);
r.get('/offers/personalized', authRequired, offerCtrl.listPersonalized);
r.post('/offers/:id/buy', require('../controllers/billing.controller').removed); // v1.8: offers are bought with Google Play

module.exports = r;
