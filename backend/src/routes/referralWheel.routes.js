const r = require('express').Router();
const { authRequired } = require('../middleware/auth');
const validate = require('../middleware/validate');
const ctrl = require('../controllers/referralWheel.controller');

r.get('/', authRequired, ctrl.status);
r.post('/spin', authRequired, ctrl.spinValidators, validate, ctrl.spin);
r.get('/leaderboard', authRequired, ctrl.leaderboard);

module.exports = r;
