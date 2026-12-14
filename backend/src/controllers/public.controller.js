const prisma = require('../config/db');
const { asyncHandler } = require('../utils/helpers');
const { getSettings } = require('../services/appSettings.service');
const vipService = require('../services/vip.service');
const maintenance = require('../services/maintenance.service');

const clientConfig = asyncHandler(async (_req, res) => {
  const [settings, packages] = await Promise.all([
    getSettings(),
    prisma.pointPackage.findMany({
      where: { isActive: true },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    }),
  ]);

  const publicAds = { ...settings.ads };
  delete publicAds.excludedUserIds;

  res.json({
    success: true,
    config: {
      app: settings.app,
      ads: publicAds,
      rewards: settings.rewards,
      wheel: settings.wheel,
      // v1.8: the chest's possible rewards without their weights (chances are never sent to users)
      chest: { ...settings.chest, rewards: (settings.chest.rewards || []).filter((r) => r.enabled !== false).map(({ weight, ...rest }) => rest) },
      dailyTasks: settings.dailyTasks,
      achievements: settings.achievements,
      levels: settings.levels,
      notifications: settings.notifications,
      campaignPricing: settings.campaignPricing,
      campaignRewards: settings.campaignRewards,
      campaignRules: settings.campaignRules,
      payments: settings.payments,
      features: settings.features,
      // v1.6 — everything below is decided by the admin panel (no value is fixed inside the app)
      updates: settings.updates,
      taskBonus: { enabled: settings.taskBonus.enabled, points: settings.taskBonus.points, appliesTo: settings.taskBonus.appliesTo },
      referralProgram: { perQualifiedEnabled: settings.referralProgram.perQualifiedEnabled, referralBonusPoints: settings.referralProgram.perQualifiedEnabled === false ? 0 : Number(settings.rewards.referralBonusPoints || 0), milestonesEnabled: settings.referralProgram.milestonesEnabled, milestones: settings.referralProgram.milestonesEnabled ? settings.referralProgram.milestones : [] },
      vip: {
        enabled: settings.vipPro.enabled !== false,
        currency: settings.vipPro.currency || 'USD',
        plans: (settings.vipPro.plans || []).filter((p) => p.enabled !== false).map(vipService.publicPlan),
        rewards: settings.vipPro.rewards,
      },
      packages: packages.map((item) => ({
        ...item,
        points: item.points.toString(),
        bonusPoints: item.bonusPoints.toString(),
      })),
    },
  });
});

/** GET /api/app/state?build=13 — maintenance (with countdown), update decision for this build, official links. */
const appState = asyncHandler(async (req, res) => {
  const state = await maintenance.appState({ build: req.query.build, req });
  res.set('Cache-Control', 'no-store');
  res.json({ success: true, ...state });
});

module.exports = { clientConfig, appState };
