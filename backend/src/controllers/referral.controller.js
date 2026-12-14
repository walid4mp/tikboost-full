const prisma = require('../config/db');
const { asyncHandler } = require('../utils/helpers');
const { getSettings } = require('../services/appSettings.service');
const referralAdmin = require('../services/referralAdmin.service');
const { maskEmail } = require('../utils/emailAddress');

/**
 * Referral summary for the app (v1.6): every number comes from the server (real invites + admin adjustments),
 * so an admin change is visible on the next refresh without a new app version. Referees are shown with a
 * masked e-mail only (a referrer must not see other people's addresses).
 */
const summary = asyncHandler(async (req, res) => {
  const [settings, stats, invites, bonus] = await Promise.all([
    getSettings(),
    referralAdmin.statsFor(prisma, req.user),
    prisma.referralInvite.findMany({
      where: { referrerId: req.user.id },
      orderBy: { createdAt: 'desc' },
      take: 200,
      include: { referee: { select: { id: true, name: true, email: true, createdAt: true } } },
    }),
    prisma.pointLog.aggregate({ where: { userId: req.user.id, reason: 'REFERRAL_BONUS' }, _sum: { delta: true } }),
  ]);
  const referrals = invites.map((i) => ({
    id: i.referee ? i.referee.id : i.id,
    name: i.referee ? i.referee.name : '',
    email: i.referee ? maskEmail(i.referee.email) : '',
    createdAt: i.referee ? i.referee.createdAt : i.createdAt,
    status: i.status,
  }));
  res.json({
    success: true,
    code: req.user.referralCode,
    // v1.8: a real invitation page (the old `/?ref=` link opened the admin login page)
    link: `${String(process.env.APP_URL || '').replace(/\/+$/, '')}/invite/${req.user.referralCode}`,
    playLink: require('./invite.controller').playLinkFor(req.user.referralCode, settings.app.downloadUrl || undefined),
    downloadUrl: settings.app.downloadUrl || '',
    friends: stats.invitedCount,
    successful: stats.successfulCount,
    pending: stats.pendingCount,
    adminAdjusted: stats.adminAdjustment,
    rewardCount: stats.rewardCount,
    nextMilestone: stats.nextMilestone,
    milestones: stats.milestones,
    progressPct: stats.progressPct,
    earned: (bonus._sum.delta || 0n).toString(),
    referralBonusPoints: settings.referralProgram?.perQualifiedEnabled === false ? 0 : Number(settings.rewards?.referralBonusPoints || 0),
    referrals,
  });
});

/** Referral rewards history (ledger rows of this user only). */
const history = asyncHandler(async (req, res) => {
  const rows = await prisma.pointLog.findMany({ where: { userId: req.user.id, reason: 'REFERRAL_BONUS' }, orderBy: { createdAt: 'desc' }, take: 100 });
  res.json({ success: true, items: rows.map((r) => ({ id: r.id, delta: String(r.delta), kind: r.kind || 'REFERRAL_BONUS', note: r.note, createdAt: r.createdAt })) });
});

module.exports = { summary, history };
