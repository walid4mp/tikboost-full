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
    // v1.8: why an invite did not count (shown to the referrer), and when it counted
    rejectReason: i.status === 'REJECTED' ? (i.rejectReason || null) : null,
    qualifiedAt: i.qualifiedAt || null,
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

/**
 * Referral history (v1.8): the invites (masked e-mail, status, why one did not count) AND every reward they gave:
 * referral points (ledger rows of this user only) and the referral-wheel prizes.
 */
const history = asyncHandler(async (req, res) => {
  const [rows, invites, spins] = await Promise.all([
    prisma.pointLog.findMany({ where: { userId: req.user.id, reason: 'REFERRAL_BONUS' }, orderBy: { createdAt: 'desc' }, take: 100 }),
    prisma.referralInvite.findMany({ where: { referrerId: req.user.id }, orderBy: { createdAt: 'desc' }, take: 100, include: { referee: { select: { name: true, email: true } } } }),
    prisma.referralSpin.findMany({ where: { userId: req.user.id }, orderBy: { createdAt: 'desc' }, take: 50, select: { id: true, prizeLabel: true, points: true, createdAt: true } }),
  ]);
  res.json({
    success: true,
    items: rows.map((r) => ({ id: r.id, delta: String(r.delta), kind: r.kind || 'REFERRAL_BONUS', note: r.note, createdAt: r.createdAt })),
    invites: invites.map((i) => ({ id: i.id, name: i.referee ? i.referee.name : '', email: i.referee ? maskEmail(i.referee.email) : '', status: i.status, rejectReason: i.status === 'REJECTED' ? (i.rejectReason || null) : null, createdAt: i.createdAt, qualifiedAt: i.qualifiedAt || null })),
    wheelPrizes: spins.map((x) => ({ id: x.id, label: x.prizeLabel, points: String(x.points || 0), createdAt: x.createdAt })),
  });
});

module.exports = { summary, history };
