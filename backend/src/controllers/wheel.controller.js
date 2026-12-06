const crypto = require('crypto');
const lucky = require('../services/luckyWheel.service');
const { asyncHandler } = require('../utils/helpers');
const { getSettings, getOrCreateDailyUsage } = require('../services/appSettings.service');
const { buildRewardStatus } = require('./rewards.controller');

/** GET /api/wheel/prizes - segments (with server-computed chance %) + the user's wheel status. */
const prizes = asyncHandler(async (req, res) => {
  const [list, cfg, settings, usage] = await Promise.all([
    lucky.listPrizes(), lucky.getConfig(), getSettings(), getOrCreateDailyUsage(req.user.id),
  ]);
  const prisma = require('../config/db');
  res.json({
    success: true,
    prizes: list,
    status: await lucky.userStatus(prisma, req.user.id, cfg, Date.now(), usage),
    rewards: buildRewardStatus(settings, usage),
    confettiThreshold: cfg.confettiThreshold,
  });
});

/** POST /api/wheel/spin {requestId, useExtraSpin?} - the server alone picks and pays the prize. */
const spin = asyncHandler(async (req, res) => {
  // apps older than 1.5.0 do not send a requestId: keep them working (no retry protection for them, like before)
  const requestId = req.body?.requestId || `legacy-${crypto.randomUUID()}`;
  const out = await lucky.spin(req.user.id, { requestId, useExtraSpin: Boolean(req.body?.useExtraSpin) });
  const [settings, usage] = await Promise.all([getSettings(), getOrCreateDailyUsage(req.user.id)]);
  res.json({ ...out, rewards: buildRewardStatus(settings, usage) });
});

module.exports = { prizes, spin };
