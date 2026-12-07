const rw = require('../services/referralWheel.service');
const R = require('../services/wheelRewards.service');
const { body } = require('express-validator');
const { asyncHandler } = require('../utils/helpers');

const status = asyncHandler(async (req, res) => res.json(await rw.status(req.user.id)));

const spinValidators = [body('requestId').isString().trim().isLength({ min: 8, max: 64 }).withMessage('requestId required')];

const spin = asyncHandler(async (req, res) => res.json(await rw.spin(req.user.id, req.body.requestId, Date.now(), R.clientFeatures(req))));

const leaderboard = asyncHandler(async (req, res) => {
  const cfg = await rw.getConfig();
  const c = await rw.userCounts(require('../config/db'), req.user.id);
  res.json({ success: true, leaderboard: await rw.leaderboardView(cfg, req.user.id, { hasSpun: c.spinsCount > 0 }) });
});

module.exports = { status, spin, spinValidators, leaderboard };
