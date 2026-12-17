const r = require('express').Router();
const { authRequired } = require('../middleware/auth');
const ctrl = require('../controllers/public.controller');

r.get('/config/client', ctrl.clientConfig);
r.get('/app/state', ctrl.appState);
// v1.10: published prize odds (Google Play: chance-based rewards must disclose odds)
r.get('/odds', require('../controllers/odds.controller').publicJson);
r.get('/odds/me', authRequired, require('../controllers/odds.controller').mine);

module.exports = r;
