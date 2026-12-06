const r = require('express').Router();
const { authRequired } = require('../middleware/auth');
const ctrl = require('../controllers/referral.controller');

r.get('/', authRequired, ctrl.summary);
r.get('/history', authRequired, ctrl.history);

module.exports = r;
