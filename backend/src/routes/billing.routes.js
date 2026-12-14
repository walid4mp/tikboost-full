const r = require('express').Router();
const { authRequired } = require('../middleware/auth');
const billing = require('../controllers/billing.controller');

r.get('/google-play/config', authRequired, billing.config);
r.post('/google-play/verify', authRequired, billing.verify);
r.post('/google-play/restore', authRequired, billing.restore);
// Pub/Sub push: authenticated by Google's OIDC token (or the shared ?token= secret), never by a user session
r.post('/google-play/rtdn', billing.rtdn);

module.exports = r;
