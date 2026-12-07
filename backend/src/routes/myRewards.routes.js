// GET /api/my-rewards — "جوائزي": rewards won on both wheels (and granted by an admin), summary and spin history.
const r = require('express').Router();
const { authRequired } = require('../middleware/auth');
const ctrl = require('../controllers/wheel.controller');

r.get('/', authRequired, ctrl.myRewards);

module.exports = r;
