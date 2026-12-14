const crypto = require('crypto');
const lucky = require('../services/luckyWheel.service');
const R = require('../services/wheelRewards.service');
const { asyncHandler } = require('../utils/helpers');
const { getSettings, getOrCreateDailyUsage } = require('../services/appSettings.service');
const { buildRewardStatus } = require('./rewards.controller');

/** GET /api/wheel/prizes - the segments THIS user can win (no odds: admin-only since v1.8) + the user's wheel status. */
const prizes = asyncHandler(async (req, res) => {
  const [list, cfg, settings, usage] = await Promise.all([
    lucky.prizesFor(req.user.id), lucky.getConfig(), getSettings(), getOrCreateDailyUsage(req.user.id),
  ]);
  const prisma = require('../config/db');
  res.json({
    success: true,
    prizes: list,
    status: await lucky.userStatus(prisma, req.user.id, cfg, Date.now(), usage),
    rewards: buildRewardStatus(settings, usage),
    confettiThreshold: cfg.confettiThreshold,
    terms: cfg.terms, // published rules (v1.8) — the odds are never sent to users
  });
});

/** POST /api/wheel/spin {requestId, useExtraSpin?} - the server alone picks and delivers the prize. */
const spin = asyncHandler(async (req, res) => {
  // apps older than 1.5.0 do not send a requestId: keep them working (no retry protection for them, like before)
  const requestId = req.body?.requestId || `legacy-${crypto.randomUUID()}`;
  const out = await lucky.spin(req.user.id, { requestId, useExtraSpin: Boolean(req.body?.useExtraSpin), features: R.clientFeatures(req) });
  const [settings, usage] = await Promise.all([getSettings(), getOrCreateDailyUsage(req.user.id)]);
  res.json({ ...out, rewards: buildRewardStatus(settings, usage) });
});

/** GET /api/my-rewards?wheel=&status=&page= - the user's rewards wallet ("جوائزي") from both wheels. */
const myRewards = asyncHandler(async (req, res) => {
  res.json(await R.myRewards(req.user.id, { wheel: req.query.wheel, status: req.query.status, page: req.query.page, limit: req.query.limit }));
});

module.exports = { prizes, spin, myRewards };
