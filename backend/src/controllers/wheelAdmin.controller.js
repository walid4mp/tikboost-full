/**
 * Admin API for "إدارة العجلات والمسابقات". Authentication, role and the `wheels` permission are enforced
 * by routes/admin.routes.js (server side). Every write is recorded in AdminLog (who / what / when / ip).
 */
const prisma = require('../config/db');
const { AppError } = require('../utils/errors');
const { asyncHandler } = require('../utils/helpers');
const lucky = require('../services/luckyWheel.service');
const rw = require('../services/referralWheel.service');
const E = require('../services/wheelEngine');

const jsonSafe = (v) => JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x)));
const audit = (actor, action, target, details) =>
  prisma.adminLog.create({ data: { actorId: actor.id, action, target: target || null, details: details == null ? undefined : jsonSafe(details), ip: actor.lastIp || '' } });

const page = (q) => {
  const p = Math.max(1, parseInt(q.page, 10) || 1);
  const size = Math.min(200, Math.max(1, parseInt(q.pageSize || q.limit, 10) || 50));
  return { skip: (p - 1) * size, take: size, page: p, pageSize: size };
};
const dateRange = (q) => {
  const r = {};
  if (q.from) { const d = new Date(q.from); if (!Number.isNaN(d.getTime())) r.gte = d; }
  if (q.to) { const d = new Date(q.to); if (!Number.isNaN(d.getTime())) r.lte = d; }
  return Object.keys(r).length ? r : undefined;
};
const userSearch = (q) => (q.q ? { user: { OR: [{ email: { contains: String(q.q), mode: 'insensitive' } }, { name: { contains: String(q.q), mode: 'insensitive' } }, { id: { contains: String(q.q) } }] } } : {});
const big = (v) => (v == null ? '0' : String(v));

function csvCell(v) {
  let s = v == null ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // spreadsheet formula-injection guard
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
function sendCsv(res, name, header, rows) {
  const body = '﻿' + [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${name}-${new Date().toISOString().slice(0, 10)}.csv"`);
  res.send(body);
}

/* ------------------------------------------------------------ main wheel */

const mainGetConfig = asyncHandler(async (_req, res) => {
  const [config, prizes] = await Promise.all([lucky.getConfig(), prisma.wheelPrize.findMany({ where: { isActive: true, deletedAt: null } })]);
  res.json({ success: true, config, ...config, activePrizes: prizes.length });
});

const mainPutConfig = asyncHandler(async (req, res) => {
  const { before, after } = await lucky.saveConfig(req.body || {});
  // keep the legacy settings (used by the missions/chest code) in sync
  try {
    await require('../services/appSettings.service').updateSettings({ wheel: { dailySpinsLimit: after.dailySpinsLimit, maxExtraSpinsPerDay: after.maxExtraSpinsPerDay, confettiThreshold: after.confettiThreshold } });
  } catch (e) { console.warn('[wheels] legacy settings sync failed:', e.message); }
  await audit(req.user, 'WHEEL_MAIN_CONFIG_UPDATE', 'lucky_wheel', { before, after });
  res.json({ success: true, config: after, ...after });
});

async function spinRows(where, skip, take) {
  const rows = await prisma.spinLog.findMany({ where, orderBy: { createdAt: 'desc' }, skip, take, include: { user: { select: { id: true, name: true, email: true } }, prize: { select: { label: true, type: true, giftText: true } } } });
  return rows.map((r) => ({
    id: r.id, userId: r.userId, name: r.user?.name || '', email: r.user?.email || '', prize: r.prize?.label || '', prizeType: r.prize?.type || 'POINTS',
    giftText: r.prize?.giftText || null, points: big(r.points), isExtraSpin: r.isExtraSpin, createdAt: r.createdAt.toISOString(),
  }));
}

const mainSpins = asyncHandler(async (req, res) => {
  const { skip, take, page: p, pageSize } = page(req.query);
  const where = { ...userSearch(req.query) };
  const range = dateRange(req.query); if (range) where.createdAt = range;
  const [items, total] = await Promise.all([spinRows(where, skip, take), prisma.spinLog.count({ where })]);
  res.json({ success: true, items, total, page: p, pageSize });
});

async function userNames(ids) {
  const users = await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, email: true } });
  return new Map(users.map((u) => [u.id, u]));
}

async function mainStatsData() {
  const [perUserRaw, perPrizeRaw] = await Promise.all([
    prisma.spinLog.groupBy({ by: ['userId'], _count: { _all: true }, _sum: { points: true }, orderBy: { _count: { userId: 'desc' } }, take: 200 }),
    prisma.spinLog.groupBy({ by: ['prizeId'], _count: { _all: true }, _sum: { points: true }, orderBy: { _count: { prizeId: 'desc' } } }),
  ]);
  const totals = await prisma.spinLog.aggregate({ _count: { _all: true }, _sum: { points: true } });
  const participants = (await prisma.spinLog.groupBy({ by: ['userId'], _count: { _all: true } })).length;
  const names = await userNames(perUserRaw.map((r) => r.userId));
  const prizes = await prisma.wheelPrize.findMany({ where: { id: { in: perPrizeRaw.map((r) => r.prizeId) } }, select: { id: true, label: true } });
  const pl = new Map(prizes.map((p) => [p.id, p.label]));
  return {
    participants, totalSpins: totals._count._all, totalPointsDistributed: big(totals._sum.points),
    perUser: perUserRaw.map((r) => ({ userId: r.userId, name: names.get(r.userId)?.name || '', email: names.get(r.userId)?.email || '', spins: r._count._all, points: big(r._sum.points) })),
    topPrizes: perPrizeRaw.map((r) => ({ prizeId: r.prizeId, label: pl.get(r.prizeId) || '', wins: r._count._all, points: big(r._sum.points) })),
  };
}
const mainStats = asyncHandler(async (_req, res) => res.json({ success: true, ...(await mainStatsData()) }));

const mainExport = asyncHandler(async (req, res) => {
  const where = {}; const range = dateRange(req.query); if (range) where.createdAt = range;
  const rows = await spinRows(where, 0, 50000);
  sendCsv(res, 'tikboz-lucky-wheel', ['id', 'userId', 'name', 'email', 'prize', 'type', 'points', 'extraSpin', 'createdAt'],
    rows.map((r) => [r.id, r.userId, r.name, r.email, r.prize, r.prizeType, r.points, r.isExtraSpin ? 'yes' : 'no', r.createdAt]));
});

/* ------------------------------------------------------------ referral wheel */

const refGetConfig = asyncHandler(async (_req, res) => {
  const config = await rw.getConfig({ fresh: true });
  const prizes = await prisma.referralWheelPrize.count({ where: { isActive: true, deletedAt: null } });
  res.json({ success: true, config, ...config, activePrizes: prizes, scheduleLabel: E.scheduleLabel(config.schedule) });
});

const refPutConfig = asyncHandler(async (req, res) => {
  if (req.body && req.body.enabled === true) {
    const n = await prisma.referralWheelPrize.count({ where: { isActive: true, deletedAt: null } });
    if (n === 0) throw new AppError('أضف جائزة مفعّلة واحدة على الأقل قبل تشغيل عجلة الإحالة.', 400, 'NO_PRIZES');
  }
  const { before, after } = await rw.saveConfig(req.body || {});
  await audit(req.user, 'WHEEL_REFERRAL_CONFIG_UPDATE', 'referral_wheel', { before, after });
  res.json({ success: true, config: after, ...after, scheduleLabel: E.scheduleLabel(after.schedule) });
});

const withChance = (items) => {
  const act = items.filter((i) => i.isActive); const pct = E.chancePcts(act); const m = new Map(act.map((a, i) => [a.id, pct[i]]));
  return items.map((i) => ({ ...i, points: big(i.points), chancePct: m.get(i.id) ?? 0 }));
};

function prizeInput(b, partial) {
  const d = {};
  if (!partial || b.label !== undefined) { const l = String(b.label || '').trim(); if (!l) throw new AppError('اسم الجائزة مطلوب.', 400); d.label = l.slice(0, 80); }
  if (!partial || b.points !== undefined) d.points = BigInt(Math.max(0, Math.floor(Number(b.points) || 0)));
  if (!partial || b.type !== undefined) { const t = String(b.type || 'POINTS').toUpperCase(); if (!['POINTS', 'GIFT', 'NOTHING'].includes(t)) throw new AppError('نوع الجائزة غير صالح.', 400); d.type = t; }
  if (b.giftText !== undefined) d.giftText = String(b.giftText || '').trim().slice(0, 200) || null;
  if (!partial || b.weight !== undefined) { const w = Math.floor(Number(b.weight)); if (!(w >= 0 && w <= 100000)) throw new AppError('الوزن غير صالح.', 400); d.weight = w; }
  if (b.color !== undefined) { if (!/^#[0-9a-fA-F]{6}$/.test(String(b.color))) throw new AppError('اللون غير صالح.', 400); d.color = String(b.color); }
  if (b.isActive !== undefined) d.isActive = !!b.isActive;
  if (b.sortOrder !== undefined) d.sortOrder = Math.floor(Number(b.sortOrder)) || 0;
  { const term = E.cashLikePrizeTerm(d.giftText, d.type === 'GIFT' ? d.label : null); if (term) throw new AppError(`الهدية يجب أن تكون ميزة داخل التطبيق فقط؛ لا يُسمح بجوائز نقدية أو بطاقات هدايا أو عملات (${term}).`, 400, 'PRIZE_CASH_NOT_ALLOWED'); }
  return d;
}

const refPrizesList = asyncHandler(async (_req, res) => {
  const items = await prisma.referralWheelPrize.findMany({ orderBy: { sortOrder: 'asc' } });
  const list = withChance(items);
  res.json({ success: true, items: list, totalWeight: items.filter((i) => i.isActive).reduce((s, i) => s + Math.max(0, i.weight), 0) });
});

const refPrizeCreate = asyncHandler(async (req, res) => {
  const data = prizeInput(req.body || {}, false);
  const last = await prisma.referralWheelPrize.findFirst({ orderBy: { sortOrder: 'desc' } });
  const prize = await prisma.referralWheelPrize.create({ data: { color: '#7c4dff', sortOrder: (last?.sortOrder ?? 0) + 1, ...data } });
  await audit(req.user, 'WHEEL_REFERRAL_PRIZE_CREATE', prize.id, data);
  res.json({ success: true, prize: { ...prize, points: big(prize.points) } });
});

const refPrizeUpdate = asyncHandler(async (req, res) => {
  const data = prizeInput(req.body || {}, true);
  const prize = await prisma.referralWheelPrize.update({ where: { id: req.params.id }, data });
  await audit(req.user, 'WHEEL_REFERRAL_PRIZE_UPDATE', prize.id, data);
  res.json({ success: true, prize: { ...prize, points: big(prize.points) } });
});

const refPrizeDelete = asyncHandler(async (req, res) => {
  const used = await prisma.referralSpin.count({ where: { prizeId: req.params.id } });
  if (used > 0) await prisma.referralWheelPrize.update({ where: { id: req.params.id }, data: { isActive: false } });
  else await prisma.referralWheelPrize.delete({ where: { id: req.params.id } });
  await audit(req.user, 'WHEEL_REFERRAL_PRIZE_DELETE', req.params.id, { softDeleted: used > 0 });
  res.json({ success: true, softDeleted: used > 0 });
});

async function refSpinRows(where, skip, take) {
  const rows = await prisma.referralSpin.findMany({ where, orderBy: { createdAt: 'desc' }, skip, take, include: { user: { select: { id: true, name: true, email: true } } } });
  return rows.map((r) => ({ id: r.id, userId: r.userId, name: r.user?.name || '', email: r.user?.email || '', prize: r.prizeLabel, points: big(r.points), invitesConsumed: r.invitesConsumed, roundKey: r.roundKey, createdAt: r.createdAt.toISOString() }));
}

const refSpins = asyncHandler(async (req, res) => {
  const { skip, take, page: p, pageSize } = page(req.query);
  const where = { ...userSearch(req.query) }; const range = dateRange(req.query); if (range) where.createdAt = range;
  const [items, total] = await Promise.all([refSpinRows(where, skip, take), prisma.referralSpin.count({ where })]);
  res.json({ success: true, items, total, page: p, pageSize });
});

const refStats = asyncHandler(async (_req, res) => {
  const [perUser, perPrize, totals, invites] = await Promise.all([
    prisma.referralSpin.groupBy({ by: ['userId'], _count: { _all: true }, _sum: { points: true, invitesConsumed: true }, orderBy: { _count: { userId: 'desc' } }, take: 200 }),
    prisma.referralSpin.groupBy({ by: ['prizeLabel'], _count: { _all: true }, _sum: { points: true }, orderBy: { _count: { prizeLabel: 'desc' } } }),
    prisma.referralSpin.aggregate({ _count: { _all: true }, _sum: { points: true, invitesConsumed: true } }),
    prisma.referralInvite.groupBy({ by: ['status'], _count: { _all: true } }),
  ]);
  const participants = (await prisma.referralSpin.groupBy({ by: ['userId'], _count: { _all: true } })).length;
  const names = await userNames(perUser.map((r) => r.userId));
  const inv = Object.fromEntries(invites.map((r) => [r.status, r._count._all]));
  res.json({
    success: true, participants, totalSpins: totals._count._all, totalPointsDistributed: big(totals._sum.points), totalInvitesConsumed: Number(totals._sum.invitesConsumed || 0),
    invites: { PENDING: inv.PENDING || 0, QUALIFIED: inv.QUALIFIED || 0, REJECTED: inv.REJECTED || 0 },
    perUser: perUser.map((r) => ({ userId: r.userId, name: names.get(r.userId)?.name || '', email: names.get(r.userId)?.email || '', spins: r._count._all, points: big(r._sum.points), invitesConsumed: Number(r._sum.invitesConsumed || 0) })),
    topPrizes: perPrize.map((r) => ({ label: r.prizeLabel, wins: r._count._all, points: big(r._sum.points) })),
  });
});

const refLeaderboard = asyncHandler(async (_req, res) => {
  const cfg = await rw.getConfig();
  const rows = await rw.rankedInviters(cfg, { take: Math.max(cfg.leaderboard.size, cfg.leaderboard.winnersCount, 10) });
  res.json({ success: true, periodStart: cfg.leaderboard.periodStart, periodEnd: cfg.leaderboard.periodEnd, entries: rows.map((r) => ({ rank: r.rank, userId: r.userId, name: r.name, email: r.email, invites: r.invites })) });
});

const refInvites = asyncHandler(async (req, res) => {
  const { skip, take, page: p, pageSize } = page(req.query);
  const where = {};
  if (['PENDING', 'QUALIFIED', 'REJECTED'].includes(String(req.query.status))) where.status = String(req.query.status);
  const [rows, total] = await Promise.all([
    prisma.referralInvite.findMany({ where, orderBy: { createdAt: 'desc' }, skip, take, include: { referrer: { select: { id: true, name: true, email: true } }, referee: { select: { id: true, name: true, email: true, emailVerified: true } } } }),
    prisma.referralInvite.count({ where }),
  ]);
  res.json({
    success: true, total, page: p, pageSize,
    items: rows.map((r) => ({ id: r.id, status: r.status, rejectReason: r.rejectReason, isLegacy: r.isLegacy, qualifiedAt: r.qualifiedAt ? r.qualifiedAt.toISOString() : null, createdAt: r.createdAt.toISOString(),
      referrer: r.referrer, referee: r.referee })),
  });
});

const refInviteReject = asyncHandler(async (req, res) => {
  const reason = String(req.body?.reason || '').trim().slice(0, 120);
  if (!reason) throw new AppError('سبب الرفض مطلوب.', 400, 'REASON_REQUIRED');
  const upd = await prisma.referralInvite.updateMany({ where: { id: req.params.id, status: { in: ['PENDING', 'QUALIFIED'] } }, data: { status: 'REJECTED', rejectReason: reason, qualifiedAt: null } });
  if (upd.count !== 1) throw new AppError('الدعوة غير موجودة أو مرفوضة مسبقاً.', 404, 'INVITE_NOT_FOUND');
  await audit(req.user, 'WHEEL_REFERRAL_INVITE_REJECT', req.params.id, { reason });
  res.json({ success: true });
});

const refAwards = asyncHandler(async (req, res) => {
  const { skip, take, page: p, pageSize } = page(req.query);
  const [rows, total] = await Promise.all([
    prisma.referralContestAward.findMany({ orderBy: { createdAt: 'desc' }, skip, take }),
    prisma.referralContestAward.count({}),
  ]);
  const names = await userNames(rows.map((r) => r.userId));
  res.json({ success: true, total, page: p, pageSize, items: rows.map((r) => ({ id: r.id, contestKey: r.contestKey, rank: r.rank, userId: r.userId, name: names.get(r.userId)?.name || '', email: names.get(r.userId)?.email || '', points: big(r.points), invites: r.invites, label: r.label, createdAt: r.createdAt.toISOString() })) });
});

const refExport = asyncHandler(async (req, res) => {
  const where = {}; const range = dateRange(req.query); if (range) where.createdAt = range;
  const rows = await refSpinRows(where, 0, 50000);
  sendCsv(res, 'tikboz-referral-wheel', ['id', 'userId', 'name', 'email', 'prize', 'points', 'invitesConsumed', 'round', 'createdAt'],
    rows.map((r) => [r.id, r.userId, r.name, r.email, r.prize, r.points, r.invitesConsumed, r.roundKey, r.createdAt]));
});

const overview = asyncHandler(async (_req, res) => {
  const [lc, rc, ms, rs] = await Promise.all([
    lucky.getConfig(), rw.getConfig(), mainStatsData(),
    Promise.all([prisma.referralSpin.aggregate({ _count: { _all: true }, _sum: { points: true } }), prisma.referralSpin.groupBy({ by: ['userId'], _count: { _all: true } })]),
  ]);
  const rv = rw.scheduleView(rc, Date.now());
  res.json({
    success: true,
    main: { state: lucky.wheelState(lc, Date.now()), enabled: lc.enabled, startsAt: lc.startsAt, endsAt: lc.endsAt, participants: ms.participants, totalSpins: ms.totalSpins, totalPointsDistributed: ms.totalPointsDistributed },
    referral: { state: rv.state, enabled: rc.enabled, label: rv.label, nextOpenAt: rv.nextOpenAt, closesAt: rv.closesAt, requiredInvites: rc.requiredInvites, participants: rs[1].length, totalSpins: rs[0]._count._all, totalPointsDistributed: big(rs[0]._sum.points) },
  });
});

module.exports = {
  overview, mainGetConfig, mainPutConfig, mainSpins, mainStats, mainExport,
  refGetConfig, refPutConfig, refPrizesList, refPrizeCreate, refPrizeUpdate, refPrizeDelete,
  refSpins, refStats, refLeaderboard, refInvites, refInviteReject, refAwards, refExport,
};
