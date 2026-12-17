/**
 * TIKBOZ v1.7 — Wheel Management (admin): prizes of both wheels with all prize types and VIP offers, the odds
 * table (must total 100 %), participants, winners, per-user grants (participations / points / VIP / prize / offer)
 * and recorded corrections. Mounted under /api/admin/wheels (auth + 'wheels' permission in admin.routes.js);
 * granting points also needs 'points', granting VIP also needs 'vip'. Every write is in the append-only AdminLog.
 */
const crypto = require('crypto');
const prisma = require('../config/db');
const { AppError } = require('../utils/errors');
const { asyncHandler } = require('../utils/helpers');
const { hasAdminPermission } = require('../middleware/adminPermissions');
const { getSettings } = require('../services/appSettings.service');
const { adjustPoints } = require('../services/points.service');
const vip = require('../services/vip.service');
const E = require('../services/wheelEngine');
const R = require('../services/wheelRewards.service');
const rw = require('../services/referralWheel.service');
const lucky = require('../services/luckyWheel.service');

const WHEEL_PARAM = { main: 'LUCKY', lucky: 'LUCKY', referral: 'REFERRAL' };
const wheelOf = (req) => { const w = WHEEL_PARAM[String(req.params.wheel || '').toLowerCase()]; if (!w) throw new AppError('عجلة غير معروفة', 404, 'WHEEL_UNKNOWN'); return w; };
const modelOf = (wheel) => prisma[R.WHEELS[wheel].prizeModel];
const spinModelOf = (wheel) => prisma[R.WHEELS[wheel].spinModel];
const iso = (d) => (d ? new Date(d).toISOString() : null);
const jsonSafe = (o) => JSON.parse(JSON.stringify(o, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)));

async function audit(client, req, action, target, details) {
  await client.adminLog.create({ data: { actorId: req.user.id, action, target: target ? String(target) : null, details: jsonSafe(details || {}), ip: req.ip || req.user.lastIp || '' } });
}

function needReason(body) {
  const reason = String((body && body.reason) || '').trim();
  if (reason.length < 3) throw new AppError('اكتب سبب العملية (3 أحرف على الأقل).', 400, 'REASON_REQUIRED');
  return reason.slice(0, 300);
}

/* ------------------------------------------------------------------ prize input */

function intOrNull(v, lo, hi, name) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n < lo || n > hi) throw new AppError(`${name}: قيمة غير صالحة (${lo} – ${hi}).`, 400, 'PRIZE_FIELD');
  return n;
}
function bigOrNull(v, name) {
  if (v === null || v === undefined || v === '') return null;
  let n;
  try { n = BigInt(String(v).trim()); } catch (_) { throw new AppError(`${name}: رقم غير صالح.`, 400, 'PRIZE_FIELD'); }
  if (n < 0n || n > 1000000000000n) throw new AppError(`${name}: رقم خارج الحدود.`, 400, 'PRIZE_FIELD');
  return n;
}
function dateOrNull(v, name) {
  if (v === null || v === undefined || v === '') return null;
  const t = Date.parse(v);
  if (!Number.isFinite(t)) throw new AppError(`${name}: تاريخ غير صالح.`, 400, 'PRIZE_FIELD');
  return new Date(t);
}

async function resolveUserIds(list) {
  const raw = (Array.isArray(list) ? list : String(list || '').split(/[\s,;]+/)).map((x) => String(x).trim()).filter(Boolean).slice(0, 1000);
  const emails = raw.filter((x) => x.includes('@')).map((x) => x.toLowerCase());
  const ids = raw.filter((x) => !x.includes('@'));
  const found = await prisma.user.findMany({ where: { OR: [{ id: { in: ids } }, { email: { in: emails } }] }, select: { id: true, email: true } });
  const missing = raw.filter((x) => !found.some((u) => u.id === x || (u.email && u.email.toLowerCase() === x.toLowerCase())));
  if (missing.length) throw new AppError(`مستخدمون غير موجودين: ${missing.slice(0, 5).join('، ')}`, 400, 'TARGET_USERS_NOT_FOUND');
  return [...new Set(found.map((u) => u.id))];
}

/** Builds the full prize row from the body (merged over the existing row on update) and validates it per type. */
async function buildPrize(body, existing, settings) {
  const b = body || {};
  const cur = existing || {};
  const pick = (k) => (b[k] !== undefined ? b[k] : cur[k]);
  const label = String(pick('label') == null ? '' : pick('label')).trim();
  if (!label || label.length > 80) throw new AppError('اسم الجائزة مطلوب (حتى 80 حرفاً).', 400, 'PRIZE_LABEL');
  let type = String(pick('type') || 'POINTS').toUpperCase();
  if (type === 'GIFT') type = 'CUSTOM';
  if (!E.PRIZE_TYPES.includes(type)) throw new AppError('نوع الجائزة غير معروف.', 400, 'PRIZE_TYPE');
  const d = { label, type };

  const points = bigOrNull(pick('points'), 'النقاط');
  if (E.POINT_TYPES.includes(type)) {
    if (!points || points <= 0n) throw new AppError('حدّد عدد النقاط (أكبر من صفر).', 400, 'PRIZE_POINTS');
    d.points = points;
  } else d.points = 0n;

  const plans = (settings.vipPro?.plans || []).filter((p) => p.enabled !== false).map((p) => p.key);
  const planKey = pick('vipPlanKey') ? String(pick('vipPlanKey')) : null;
  if (planKey && !plans.includes(planKey)) throw new AppError('باقة VIP غير موجودة أو متوقفة.', 400, 'PRIZE_PLAN');
  d.vipPlanKey = ['VIP_DAYS', 'VIP_UPGRADE', 'VIP_DISCOUNT'].includes(type) ? planKey : null;

  if (E.VIP_TYPES.includes(type)) {
    d.vipDays = intOrNull(pick('vipDays'), 1, 3650, 'مدة VIP بالأيام');
    if (!d.vipDays) throw new AppError('حدّد مدة VIP بالأيام (1 – 3650).', 400, 'PRIZE_VIP_DAYS');
    const pol = pick('existingVipPolicy') ? String(pick('existingVipPolicy')).toUpperCase() : 'ADD_TO_END';
    if (!E.VIP_POLICIES.includes(pol)) throw new AppError('سياسة المشترك الحالي غير معروفة.', 400, 'PRIZE_POLICY');
    d.existingVipPolicy = pol;
    d.fallbackPoints = bigOrNull(pick('fallbackPoints'), 'نقاط الاستبدال');
    if (pol === 'CONVERT_TO_POINTS' && (!d.fallbackPoints || d.fallbackPoints <= 0n)) throw new AppError('حدّد نقاط الاستبدال عند اختيار «استبدال الجائزة بنقاط».', 400, 'PRIZE_FALLBACK');
  } else { d.vipDays = null; d.existingVipPolicy = null; d.fallbackPoints = null; }

  if (type === 'VIP_DISCOUNT') {
    d.discountPct = intOrNull(pick('discountPct'), 1, 90, 'نسبة الخصم');
    if (!d.discountPct) throw new AppError('حدّد نسبة الخصم (1 – 90%).', 400, 'PRIZE_DISCOUNT');
    d.rewardValidDays = intOrNull(pick('rewardValidDays'), 1, 365, 'صلاحية الخصم بالأيام') || 30;
  } else {
    d.discountPct = null;
    d.rewardValidDays = type === 'CUSTOM' ? intOrNull(pick('rewardValidDays'), 1, 365, 'صلاحية الهدية بالأيام') : null;
  }

  d.giftText = pick('giftText') ? String(pick('giftText')).trim().slice(0, 200) : null;
  d.description = pick('description') ? String(pick('description')).trim().slice(0, 300) : null;
  if (type === 'CUSTOM' && !d.giftText && !d.description) throw new AppError('اكتب وصف الهدية المخصصة.', 400, 'PRIZE_GIFT');
  if (type === 'CUSTOM') {
    const term = E.cashLikePrizeTerm(pick('label'), d.giftText, d.description);
    if (term) throw new AppError(`الهدية المخصصة يجب أن تكون ميزة داخل التطبيق فقط؛ لا يُسمح بجوائز نقدية أو بطاقات هدايا أو عملات (${term}).`, 400, 'PRIZE_CASH_NOT_ALLOWED');
  }
  const icon = pick('icon') ? String(pick('icon')).trim() : '';
  d.icon = icon ? icon.slice(0, 8) : null;
  const img = pick('imageUrl') ? String(pick('imageUrl')).trim() : '';
  if (img && (!/^https:\/\/[^\s]+$/i.test(img) || img.length > 500)) throw new AppError('رابط الصورة يجب أن يبدأ بـ https://', 400, 'PRIZE_IMAGE');
  d.imageUrl = img || null;
  const color = String(pick('color') || '#7C3AED');
  if (!/^#[0-9a-fA-F]{6}$/.test(color)) throw new AppError('اللون يجب أن يكون بصيغة #RRGGBB', 400, 'PRIZE_COLOR');
  d.color = color;

  d.stockTotal = intOrNull(pick('stockTotal'), 0, 1000000000, 'عدد الجوائز المتاحة');
  d.maxWinners = intOrNull(pick('maxWinners'), 0, 1000000000, 'الحد الأقصى للفائزين');
  d.maxWinsPerUser = intOrNull(pick('maxWinsPerUser'), 1, 1000000, 'الحد لكل مستخدم');
  if (existing && d.stockTotal != null && d.stockTotal < Number(existing.stockUsed || 0)) throw new AppError(`لا يمكن جعل العدد أقل من الجوائز الموزعة (${existing.stockUsed}).`, 400, 'PRIZE_STOCK_BELOW_USED');
  if (existing && d.maxWinners != null && d.maxWinners < Number(existing.winnersCount || 0)) throw new AppError(`لا يمكن جعل الحد أقل من عدد الفائزين الحالي (${existing.winnersCount}).`, 400, 'PRIZE_WINNERS_BELOW_COUNT');

  d.startsAt = dateOrNull(pick('startsAt'), 'تاريخ البداية');
  d.endsAt = dateOrNull(pick('endsAt'), 'تاريخ النهاية');
  if (d.startsAt && d.endsAt && d.endsAt <= d.startsAt) throw new AppError('تاريخ النهاية يجب أن يكون بعد البداية.', 400, 'PRIZE_DATES');

  const audience = String(pick('audience') || 'ALL').toUpperCase();
  if (!E.AUDIENCES.includes(audience)) throw new AppError('الفئة المستهدفة غير معروفة.', 400, 'PRIZE_AUDIENCE');
  d.audience = audience;
  if (audience === 'SELECTED') {
    const src = b.targetUsers !== undefined ? b.targetUsers : (b.targetUserIds !== undefined ? b.targetUserIds : cur.targetUserIds);
    const ids = await resolveUserIds(src);
    if (!ids.length) throw new AppError('حدّد مستخدماً واحداً على الأقل (معرّف أو بريد).', 400, 'PRIZE_TARGETS');
    d.targetUserIds = ids;
  } else d.targetUserIds = null;

  d.isOffer = Boolean(pick('isOffer'));
  d.isActive = pick('isActive') === undefined ? true : Boolean(pick('isActive'));
  d.sortOrder = intOrNull(pick('sortOrder'), -100000, 100000, 'الترتيب') || 0;
  if (b.chancePct !== undefined && b.chancePct !== null && b.chancePct !== '') {
    const bp = E.pctToBasisPoints(b.chancePct);
    if (bp == null) throw new AppError('احتمالية الفوز بين 0 و100% وبرقمين عشريين كحد أقصى.', 400, 'PRIZE_CHANCE');
    d.weight = bp;
  } else if (b.weight !== undefined) d.weight = intOrNull(b.weight, 0, 10000, 'الوزن') || 0;
  else if (!existing) d.weight = 0;
  return d;
}

function prizeAdminView(p, extra = {}) {
  return {
    id: p.id, label: p.label, type: E.prizeType(p), typeLabel: R.TYPE_AR[E.prizeType(p)], points: String(p.points || 0), giftText: p.giftText,
    color: p.color, weight: p.weight, chancePct: Number(((Number(p.weight) || 0) / 100).toFixed(2)), isActive: p.isActive, sortOrder: p.sortOrder,
    description: p.description, imageUrl: p.imageUrl, icon: p.icon, vipDays: p.vipDays, vipPlanKey: p.vipPlanKey, discountPct: p.discountPct,
    rewardValidDays: p.rewardValidDays, existingVipPolicy: p.existingVipPolicy, fallbackPoints: p.fallbackPoints == null ? null : String(p.fallbackPoints),
    stockTotal: p.stockTotal, stockUsed: p.stockUsed || 0, stockLeft: p.stockTotal == null ? null : Math.max(0, p.stockTotal - (p.stockUsed || 0)),
    maxWinners: p.maxWinners, winnersCount: p.winnersCount || 0, maxWinsPerUser: p.maxWinsPerUser,
    startsAt: iso(p.startsAt), endsAt: iso(p.endsAt), audience: p.audience || 'ALL', targetUserIds: p.targetUserIds || [], isOffer: !!p.isOffer,
    deletedAt: iso(p.deletedAt), ...extra,
  };
}

/* ------------------------------------------------------------------ prizes */

const plans = asyncHandler(async (_req, res) => {
  const settings = await getSettings();
  res.json({ success: true, plans: vip.plansByTier(settings).map((p) => ({ key: p.key, name: p.name, durationDays: p.durationDays, priceCents: p.priceCents, bonusPerTask: p.bonusPerTask, discountProducts: p.discountProducts || {} })) });
});

const prizesList = asyncHandler(async (req, res) => {
  const wheel = wheelOf(req);
  const includeDeleted = req.query.deleted === '1';
  const rows = await modelOf(wheel).findMany({ where: includeDeleted ? {} : { deletedAt: null }, orderBy: [{ sortOrder: 'asc' }] });
  const wins = await prisma.wheelReward.groupBy({ by: ['prizeId'], where: { wheel, source: 'SPIN', prizeId: { in: rows.map((r) => r.id) } }, _count: { _all: true } });
  const winMap = new Map(wins.map((w) => [w.prizeId, w._count._all]));
  const spins = await spinModelOf(wheel).groupBy({ by: ['prizeId'], where: { prizeId: { in: rows.map((r) => r.id) } }, _count: { _all: true } });
  const spinMap = new Map(spins.map((w) => [w.prizeId, w._count._all]));
  const active = rows.filter((r) => r.isActive && !r.deletedAt);
  const total = active.reduce((s, r) => s + (Number(r.weight) || 0), 0);
  const nowMs = Date.now();
  res.json({
    success: true, wheel,
    odds: { totalBasisPoints: total, totalPct: Number((total / 100).toFixed(2)), valid: total === 10000 },
    items: rows.map((r) => prizeAdminView(r, {
      wins: winMap.get(r.id) || 0, timesDrawn: spinMap.get(r.id) || 0,
      // why it cannot be won right now (null = can be won; AUDIENCE only means "not by every user")
      blockedReason: (() => { const why = E.prizeUnavailableReason(r, { nowMs, isVip: false, userId: null, userWins: 0, userIsWinner: true }); return why === 'AUDIENCE' ? null : why; })(),
      effectivePct: r.isActive && !r.deletedAt && total > 0 ? Number(((Number(r.weight) || 0) * 100 / total).toFixed(2)) : 0,
    })),
  });
});

const prizeCreate = asyncHandler(async (req, res) => {
  const wheel = wheelOf(req);
  const settings = await getSettings();
  const data = await buildPrize(req.body, null, settings);
  const row = await prisma.$transaction(async (tx) => {
    const created = await tx[R.WHEELS[wheel].prizeModel].create({ data });
    await tx.adminLog.create({ data: { actorId: req.user.id, action: 'WHEEL_PRIZE_CREATE', target: created.id, details: jsonSafe({ wheel, ...data }), ip: req.ip || '' } });
    return created;
  });
  res.status(201).json({ success: true, item: prizeAdminView(row) });
});

async function guardLastActive(wheel, prizeId) {
  const cfg = wheel === 'LUCKY' ? await lucky.getConfig() : await rw.getConfig();
  if (!cfg.enabled) return;
  const others = await modelOf(wheel).count({ where: { isActive: true, deletedAt: null, id: { not: prizeId } } });
  if (others === 0) throw new AppError('هذه آخر جائزة مفعّلة والعجلة تعمل. أضف جائزة أخرى أو أوقف العجلة أولاً.', 409, 'LAST_ACTIVE_PRIZE');
}

const prizeUpdate = asyncHandler(async (req, res) => {
  const wheel = wheelOf(req);
  const existing = await modelOf(wheel).findUnique({ where: { id: req.params.id } });
  if (!existing || existing.deletedAt) throw new AppError('الجائزة غير موجودة', 404);
  const settings = await getSettings();
  const data = await buildPrize(req.body, existing, settings);
  if (existing.isActive && !data.isActive) await guardLastActive(wheel, existing.id);
  const row = await prisma.$transaction(async (tx) => {
    const updated = await tx[R.WHEELS[wheel].prizeModel].update({ where: { id: existing.id }, data });
    await tx.adminLog.create({ data: { actorId: req.user.id, action: 'WHEEL_PRIZE_UPDATE', target: existing.id, details: jsonSafe({ wheel, before: prizeAdminView(existing), after: prizeAdminView(updated) }), ip: req.ip || '' } });
    return updated;
  });
  res.json({ success: true, item: prizeAdminView(row) });
});

const prizeToggle = asyncHandler(async (req, res) => {
  const wheel = wheelOf(req);
  const existing = await modelOf(wheel).findUnique({ where: { id: req.params.id } });
  if (!existing || existing.deletedAt) throw new AppError('الجائزة غير موجودة', 404);
  const next = req.body && typeof req.body.isActive === 'boolean' ? req.body.isActive : !existing.isActive;
  if (existing.isActive && !next) await guardLastActive(wheel, existing.id);
  const row = await modelOf(wheel).update({ where: { id: existing.id }, data: { isActive: next } });
  await audit(prisma, req, next ? 'WHEEL_PRIZE_ENABLE' : 'WHEEL_PRIZE_DISABLE', existing.id, { wheel, label: existing.label });
  res.json({ success: true, item: prizeAdminView(row) });
});

/** Safe delete: a prize that was ever drawn or won is kept (hidden, deletedAt) so history and winners stay intact. */
const prizeDelete = asyncHandler(async (req, res) => {
  const wheel = wheelOf(req);
  const existing = await modelOf(wheel).findUnique({ where: { id: req.params.id } });
  if (!existing || existing.deletedAt) throw new AppError('الجائزة غير موجودة', 404);
  if (existing.isActive) await guardLastActive(wheel, existing.id);
  const used = (await spinModelOf(wheel).count({ where: { prizeId: existing.id } })) + (await prisma.wheelReward.count({ where: { prizeId: existing.id } }));
  if (used > 0) {
    await modelOf(wheel).update({ where: { id: existing.id }, data: { isActive: false, deletedAt: new Date() } });
    await audit(prisma, req, 'WHEEL_PRIZE_ARCHIVE', existing.id, { wheel, label: existing.label, usedTimes: used });
    return res.json({ success: true, archived: true, message: 'الجائزة مستخدمة في نتائج سابقة، لذلك أُخفيت وبقي سجلها كما هو.' });
  }
  await modelOf(wheel).delete({ where: { id: existing.id } });
  await audit(prisma, req, 'WHEEL_PRIZE_DELETE', existing.id, { wheel, label: existing.label });
  res.json({ success: true, deleted: true });
});

/** PUT /:wheel/odds { items:[{id, chancePct}] } — every active prize, total exactly 100 %. */
const oddsSave = asyncHandler(async (req, res) => {
  const wheel = wheelOf(req);
  const active = await modelOf(wheel).findMany({ where: { isActive: true, deletedAt: null }, select: { id: true, label: true, weight: true } });
  let map;
  try { map = E.validateOdds(req.body && req.body.items, active.map((p) => p.id)); } catch (e) { throw new AppError(e.message, 400, 'ODDS_INVALID'); }
  await prisma.$transaction(async (tx) => {
    for (const p of active) await tx[R.WHEELS[wheel].prizeModel].update({ where: { id: p.id }, data: { weight: map.get(p.id) } }); // eslint-disable-line no-await-in-loop
    await tx.adminLog.create({ data: { actorId: req.user.id, action: 'WHEEL_ODDS_SAVE', target: wheel, details: jsonSafe({ before: active.map((p) => ({ id: p.id, label: p.label, pct: (Number(p.weight) || 0) / 100 })), after: active.map((p) => ({ id: p.id, pct: map.get(p.id) / 100 })) }), ip: req.ip || '' } });
  });
  res.json({ success: true, totalPct: 100 });
});

/* ------------------------------------------------------------------ participants + winners */

const participants = asyncHandler(async (req, res) => {
  const wheel = String(req.query.wheel || 'REFERRAL').toUpperCase() === 'LUCKY' ? 'LUCKY' : 'REFERRAL';
  const q = String(req.query.q || '').trim().toLowerCase();
  const filter = String(req.query.filter || '');
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 25));
  const sort = ['spins', 'referrals', 'points', 'lastSpinAt', 'participations'].includes(req.query.sort) ? req.query.sort : 'lastSpinAt';
  const spinM = spinModelOf(wheel);
  const [spins, credits, rewards, vipRewards, invites] = await Promise.all([
    spinM.groupBy({ by: ['userId'], _count: { _all: true }, _max: { createdAt: true } }),
    prisma.wheelSpinCredit.groupBy({ by: ['userId'], where: { wheel }, _sum: { quantity: true, usedCount: true } }),
    prisma.wheelReward.groupBy({ by: ['userId'], where: { wheel }, _count: { _all: true }, _sum: { points: true } }),
    prisma.wheelReward.groupBy({ by: ['userId'], where: { wheel, prizeType: { in: E.VIP_TYPES } }, _count: { _all: true } }),
    prisma.referralInvite.groupBy({ by: ['referrerId'], where: { status: 'QUALIFIED' }, _count: { _all: true } }),
  ]);
  const rows = new Map();
  const row = (id) => { if (!rows.has(id)) rows.set(id, { userId: id, spins: 0, lastSpinAt: null, participations: 0, participationsUsed: 0, prizes: 0, points: '0', vipPrizes: 0, referrals: 0 }); return rows.get(id); };
  spins.forEach((s) => { const r = row(s.userId); r.spins = s._count._all; r.lastSpinAt = s._max.createdAt ? s._max.createdAt.toISOString() : null; });
  credits.forEach((c) => { const r = row(c.userId); r.participations = Number(c._sum.quantity || 0); r.participationsUsed = Number(c._sum.usedCount || 0); });
  rewards.forEach((w) => { const r = row(w.userId); r.prizes = w._count._all; r.points = String(w._sum.points || 0); });
  vipRewards.forEach((w) => { row(w.userId).vipPrizes = w._count._all; });
  const invMap = new Map(invites.map((i) => [i.referrerId, i._count._all]));
  if (wheel === 'REFERRAL') invites.forEach((i) => { row(i.referrerId); });
  rows.forEach((r) => { r.referrals = invMap.get(r.userId) || 0; });
  const users = await prisma.user.findMany({ where: { id: { in: [...rows.keys()] } }, select: { id: true, name: true, email: true, vipProUntil: true, deletedAt: true } });
  const umap = new Map(users.map((u) => [u.id, u]));
  let list = [...rows.values()].filter((r) => umap.has(r.userId)).map((r) => {
    const u = umap.get(r.userId);
    return { ...r, name: u.name, email: u.email, vip: !!(u.vipProUntil && new Date(u.vipProUntil) > new Date()), deleted: !!u.deletedAt };
  });
  if (q) list = list.filter((r) => [r.userId, r.name, r.email].some((v) => String(v || '').toLowerCase().includes(q)));
  if (filter === 'winners') list = list.filter((r) => r.prizes > 0);
  if (filter === 'vip') list = list.filter((r) => r.vipPrizes > 0);
  if (filter === 'never') list = list.filter((r) => r.spins === 0);
  const val = (r) => (sort === 'lastSpinAt' ? (r.lastSpinAt || '') : sort === 'points' ? Number(r.points) : r[sort]);
  list.sort((a, b) => (val(a) < val(b) ? 1 : val(a) > val(b) ? -1 : 0));
  // the qualified referral count is the real one; participations available = granted - used (expired ones excluded below)
  const pageItems = list.slice((page - 1) * limit, page * limit);
  const now = new Date();
  for (const r of pageItems) r.participationsAvailable = await R.creditBalance(prisma, r.userId, wheel, now); // eslint-disable-line no-await-in-loop
  res.json({ success: true, wheel, total: list.length, page, limit, items: pageItems });
});

async function winnersQuery(req, take, skip) {
  const where = {};
  const wheel = String(req.query.wheel || '').toUpperCase();
  if (['LUCKY', 'REFERRAL', 'ADMIN'].includes(wheel)) where.wheel = wheel;
  const type = String(req.query.type || '').toUpperCase();
  if (E.PRIZE_TYPES.includes(type)) where.prizeType = type;
  const status = String(req.query.status || '').toUpperCase();
  if (R.REWARD_STATUSES.includes(status)) where.status = status;
  if (req.query.offers === '1') where.isOffer = true;
  const from = req.query.from ? new Date(req.query.from) : null;
  const to = req.query.to ? new Date(req.query.to) : null;
  if ((from && !Number.isNaN(from.getTime())) || (to && !Number.isNaN(to.getTime()))) where.createdAt = { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) };
  const q = String(req.query.q || '').trim();
  if (q) where.OR = [{ id: q }, { spinId: q }, { userId: q }, { label: { contains: q, mode: 'insensitive' } }, { user: { OR: [{ email: { contains: q, mode: 'insensitive' } }, { name: { contains: q, mode: 'insensitive' } }] } }];
  const [items, total] = await Promise.all([
    prisma.wheelReward.findMany({ where, orderBy: { createdAt: 'desc' }, take, skip, include: { user: { select: { id: true, name: true, email: true, vipProUntil: true } } } }),
    prisma.wheelReward.count({ where }),
  ]);
  const now = new Date();
  return {
    total,
    items: items.map((r) => ({
      ...R.rewardView(r, now), userId: r.userId, userName: r.user ? r.user.name : null, userEmail: r.user ? r.user.email : null,
      vipNow: !!(r.user && r.user.vipProUntil && new Date(r.user.vipProUntil) > now), vipUntilNow: r.user ? iso(r.user.vipProUntil) : null,
      spinId: r.spinId, prizeId: r.prizeId, actorId: r.actorId, reason: r.reason, correctsId: r.correctsId,
    })),
  };
}

const winners = asyncHandler(async (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 30));
  const out = await winnersQuery(req, limit, (page - 1) * limit);
  res.json({ success: true, page, limit, ...out });
});

const winnersExport = asyncHandler(async (req, res) => {
  const out = await winnersQuery(req, 5000, 0);
  const esc = (v) => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const head = ['operationId', 'createdAt', 'wheel', 'user', 'email', 'type', 'prize', 'points', 'vipDays', 'discountPct', 'status', 'vipUntilAfter', 'source'];
  const lines = out.items.map((r) => [r.operationId, r.createdAt, r.wheel, r.userName, r.userEmail, r.type, r.label, r.points, r.vipDays, r.discountPct, r.status, r.vipUntilAfter, r.source].map(esc).join(','));
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="tikboz-wheel-winners.csv"');
  res.send(`﻿${head.join(',')}\n${lines.join('\n')}`);
});

/* ------------------------------------------------------------------ individual control */

const userSummary = asyncHandler(async (req, res) => {
  // the admin may type the user id or the e-mail (stored in lower case)
  const key = String(req.params.id || '').trim();
  const u = await prisma.user.findFirst({ where: key.includes('@') ? { email: key.toLowerCase() } : { id: key }, select: { id: true, name: true, email: true, points: true, vipProUntil: true, vipPlanKey: true, deletedAt: true } });
  if (!u) throw new AppError('المستخدم غير موجود', 404, 'USER_NOT_FOUND');
  const now = new Date();
  const cfg = await rw.getConfig();
  const sync = await prisma.$transaction(async (tx) => { await rw.lockUser(tx, u.id); return rw.syncReferralCredits(tx, u.id, cfg, now); });
  const [lucky, referral, credits, rewards] = await Promise.all([
    R.creditBalance(prisma, u.id, 'LUCKY', now), R.creditBalance(prisma, u.id, 'REFERRAL', now),
    prisma.wheelSpinCredit.findMany({ where: { userId: u.id }, orderBy: { createdAt: 'desc' }, take: 30 }),
    prisma.wheelReward.findMany({ where: { userId: u.id }, orderBy: { createdAt: 'desc' }, take: 30 }),
  ]);
  res.json({
    success: true,
    user: { ...u, points: String(u.points), vipActive: vip.isActive(u, now), vipProUntil: iso(u.vipProUntil) },
    participations: { lucky, referral },
    referral: { counted: sync.counted, qualified: sync.qualifiedReal, availableTowardNext: sync.available, nextLevel: sync.next },
    credits: credits.map((c) => ({ id: c.id, wheel: c.wheel, quantity: c.quantity, usedCount: c.usedCount, source: c.source, reason: c.reason, expiresAt: iso(c.expiresAt), createdAt: iso(c.createdAt) })),
    rewards: rewards.map((r) => R.rewardView(r, now)),
  });
});

/**
 * POST /users/:id/grant { kind: SPINS|POINTS|VIP|PRIZE, wheel?, quantity?, expiresInDays?, points?, days?, planKey?,
 *                        policy?, prizeId?, reason, idempotencyKey }
 * One transaction, idempotent by idempotencyKey, recorded with the admin and the reason.
 */
const userGrant = asyncHandler(async (req, res) => {
  const b = req.body || {};
  const kind = String(b.kind || '').toUpperCase();
  const reason = needReason(b);
  const key = String(b.idempotencyKey || '').trim();
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(key)) throw new AppError('idempotencyKey مطلوب (8-64 حرفاً).', 400, 'IDEMPOTENCY_KEY_REQUIRED');
  const user = await prisma.user.findUnique({ where: { id: req.params.id } });
  if (!user || user.deletedAt) throw new AppError('المستخدم غير موجود', 404);
  if (kind === 'POINTS' && !hasAdminPermission(req.user, 'points')) throw new AppError('منح النقاط يحتاج صلاحية «النقاط».', 403, 'PERMISSION_DENIED');
  if (kind === 'VIP' && !hasAdminPermission(req.user, 'vip')) throw new AppError('منح VIP يحتاج صلاحية «VIP».', 403, 'PERMISSION_DENIED');
  const settings = await getSettings();
  const now = new Date();

  // replay of the same request
  if (kind === 'SPINS') {
    const prior = await prisma.wheelSpinCredit.findUnique({ where: { idempotencyKey: `admin-spins:${key}` } });
    if (prior) return res.json({ success: true, replayed: true, credit: prior });
  } else {
    const prior = await prisma.wheelReward.findUnique({ where: { idempotencyKey: `admin-grant:${key}` } });
    if (prior) return res.json({ success: true, replayed: true, reward: R.rewardView(prior, now) });
  }

  let out;
  if (kind === 'SPINS') {
    const wheel = String(b.wheel || '').toUpperCase() === 'LUCKY' ? 'LUCKY' : 'REFERRAL';
    const quantity = intOrNull(b.quantity, 1, 100, 'عدد المشاركات');
    if (!quantity) throw new AppError('حدّد عدد المشاركات (1 – 100).', 400, 'GRANT_QUANTITY');
    const days = intOrNull(b.expiresInDays, 1, 365, 'الصلاحية بالأيام');
    out = await prisma.$transaction(async (tx) => {
      await rw.lockUser(tx, user.id);
      const credit = await R.grantCreditsInTx(tx, { userId: user.id, wheel, quantity, source: 'ADMIN_GRANT', reason, actorId: req.user.id, idempotencyKey: `admin-spins:${key}`, expiresAt: days ? new Date(now.getTime() + days * 86400000) : null });
      await tx.adminLog.create({ data: { actorId: req.user.id, action: 'WHEEL_GRANT_SPINS', target: user.id, details: jsonSafe({ wheel, quantity, expiresInDays: days, reason, creditId: credit.id }), ip: req.ip || '' } });
      return { credit };
    });
    try { await require('../services/notifications.service').notify(user.id, '🎡 مشاركة إضافية', `حصلت على ${quantity} مشاركة في ${R.WHEELS[wheel].label}.`, 'reward', { event: 'WHEEL_SPINS_GRANTED', wheel }); } catch (_) { /* best effort */ }
    return res.status(201).json({ success: true, credit: out.credit, balance: await R.creditBalance(prisma, user.id, wheel, new Date()) });
  }

  let prize;
  let wheel = 'ADMIN';
  if (kind === 'POINTS') {
    const pts = bigOrNull(b.points, 'النقاط');
    if (!pts || pts <= 0n || pts > 10000000n) throw new AppError('حدّد عدد النقاط (1 – 10,000,000).', 400, 'GRANT_POINTS');
    prize = { id: null, type: 'POINTS', label: `${pts} نقطة من الإدارة`, points: pts };
  } else if (kind === 'VIP') {
    const days = intOrNull(b.days, 1, 3650, 'مدة VIP');
    if (!days) throw new AppError('حدّد مدة VIP بالأيام (1 – 3650).', 400, 'GRANT_VIP_DAYS');
    const planKey = b.planKey ? String(b.planKey) : null;
    if (planKey && !vip.planByKey(settings, planKey)) throw new AppError('باقة VIP غير موجودة', 400, 'VIP_PLAN_NOT_FOUND');
    const policy = E.VIP_POLICIES.includes(String(b.policy || '').toUpperCase()) ? String(b.policy).toUpperCase() : 'ADD_TO_END';
    if (policy === 'CONVERT_TO_POINTS') throw new AppError('اختر تمديداً أو ترقية عند المنح اليدوي.', 400, 'GRANT_POLICY');
    prize = { id: null, type: 'VIP_DAYS', label: `VIP ${days} يوم من الإدارة`, vipDays: days, vipPlanKey: planKey, existingVipPolicy: policy };
  } else if (kind === 'PRIZE' || kind === 'OFFER') {
    wheel = String(b.wheel || '').toUpperCase() === 'REFERRAL' ? 'REFERRAL' : 'LUCKY';
    prize = await modelOf(wheel).findUnique({ where: { id: String(b.prizeId || '') } });
    if (!prize || prize.deletedAt) throw new AppError('الجائزة غير موجودة', 404);
    if (E.prizeType(prize) === 'NOTHING') throw new AppError('لا يمكن منح «لا يوجد فوز».', 400, 'GRANT_NOTHING');
    if (kind === 'OFFER' && !prize.isOffer) throw new AppError('هذه الجائزة ليست عرض VIP.', 400, 'GRANT_NOT_OFFER');
    if (E.VIP_TYPES.includes(E.prizeType(prize)) && !hasAdminPermission(req.user, 'vip')) throw new AppError('منح VIP يحتاج صلاحية «VIP».', 403, 'PERMISSION_DENIED');
  } else {
    throw new AppError('نوع المنح غير معروف (SPINS / POINTS / VIP / PRIZE / OFFER).', 400, 'GRANT_KIND');
  }

  out = await prisma.$transaction(async (tx) => {
    await rw.lockUser(tx, user.id);
    if (prize.id && (prize.stockTotal != null || prize.maxWinners != null)) {
      // an admin grant also uses the stock (the counters stay truthful)
      await R.lockPrize(tx, wheel, prize.id);
      const fresh = await tx[R.WHEELS[wheel].prizeModel].findUnique({ where: { id: prize.id } });
      if (fresh.stockTotal != null && fresh.stockUsed >= fresh.stockTotal) throw new AppError('نفدت كمية هذه الجائزة.', 409, 'PRIZE_OUT_OF_STOCK');
      const already = await tx.wheelReward.count({ where: { userId: user.id, prizeId: prize.id } });
      if (fresh.maxWinners != null && already === 0 && fresh.winnersCount >= fresh.maxWinners) throw new AppError('وصلت الجائزة إلى الحد الأقصى للفائزين.', 409, 'PRIZE_MAX_WINNERS');
      await tx[R.WHEELS[wheel].prizeModel].update({ where: { id: prize.id }, data: { stockUsed: { increment: 1 }, ...(already === 0 ? { winnersCount: { increment: 1 } } : {}) } });
    }
    const reward = await R.deliverInTx(tx, { wheel, userId: user.id, prize, settings, now, source: 'ADMIN_GRANT', actor: req.user, reason, idempotencyKey: `admin-grant:${key}` });
    await tx.adminLog.create({ data: { actorId: req.user.id, action: `WHEEL_GRANT_${kind}`, target: user.id, details: jsonSafe({ rewardId: reward.id, wheel, prizeId: prize.id || null, label: reward.label, type: reward.prizeType, points: reward.points, vipDays: reward.vipDays, reason }), ip: req.ip || '' } });
    return { reward };
  }, { timeout: 20000, maxWait: 10000 });
  await R.notifyReward(out.reward);
  res.status(201).json({ success: true, reward: R.rewardView(out.reward, now) });
});

/**
 * POST /rewards/:id/action { action: MARK_DELIVERED | CANCEL | REVOKE_POINTS | REPLACE, reason, prizeId?, wheel? }
 * A spin result is never edited: the reward changes status and, for REPLACE, a CORRECTION reward is delivered.
 */
const rewardAction = asyncHandler(async (req, res) => {
  const b = req.body || {};
  const action = String(b.action || '').toUpperCase();
  const reason = needReason(b);
  const r = await prisma.wheelReward.findUnique({ where: { id: req.params.id } });
  if (!r) throw new AppError('العملية غير موجودة', 404);
  const now = new Date();
  const settings = await getSettings();
  const out = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "WheelReward" WHERE "id" = ${r.id} FOR UPDATE`;
    const cur = await tx.wheelReward.findUnique({ where: { id: r.id } });
    let correction = null;
    const move = async (from, to, extra = {}) => {
      const m = await tx.wheelReward.updateMany({ where: { id: cur.id, status: { in: from } }, data: { status: to, ...extra } });
      if (m.count !== 1) throw new AppError('لا يمكن تنفيذ هذا الإجراء على الحالة الحالية.', 409, 'REWARD_STATE');
    };
    if (action === 'MARK_DELIVERED') {
      if (cur.prizeType !== 'CUSTOM') throw new AppError('التسليم اليدوي للهدايا المخصصة فقط.', 400, 'REWARD_ACTION');
      await move(['PENDING'], 'DELIVERED', { deliveredAt: now });
    } else if (action === 'CANCEL') {
      if (!['VIP_DISCOUNT', 'CUSTOM'].includes(cur.prizeType)) throw new AppError('الإلغاء متاح للخصومات والهدايا غير المسلّمة. للنقاط استخدم «سحب النقاط».', 400, 'REWARD_ACTION');
      await move(['ACTIVE', 'PENDING'], 'CANCELLED');
    } else if (action === 'REVOKE_POINTS') {
      if (!E.POINT_TYPES.includes(cur.prizeType) || cur.status !== 'DELIVERED') throw new AppError('سحب النقاط لجوائز النقاط المسلّمة فقط.', 400, 'REWARD_ACTION');
      try {
        await adjustPoints(cur.userId, -BigInt(cur.points), 'ADMIN_DEDUCT', { kind: 'WHEEL_CORRECTION', refType: 'WheelReward', refId: cur.id, idempotencyKey: `wheel-revoke:${cur.id}`, actorId: req.user.id, note: `تصحيح نتيجة العجلة: ${reason}` }, tx);
      } catch (e) {
        if (e.message === 'INSUFFICIENT_POINTS') throw new AppError('رصيد المستخدم أقل من النقاط المراد سحبها.', 409, 'INSUFFICIENT_POINTS');
        throw e;
      }
      await move(['DELIVERED'], 'CANCELLED');
    } else if (action === 'REPLACE') {
      const wheel = cur.wheel === 'REFERRAL' ? 'REFERRAL' : 'LUCKY';
      const prize = await tx[R.WHEELS[wheel].prizeModel].findUnique({ where: { id: String(b.prizeId || '') } });
      if (!prize) throw new AppError('حدّد الجائزة البديلة.', 400, 'REPLACE_PRIZE');
      if (E.POINT_TYPES.includes(cur.prizeType) && cur.status === 'DELIVERED') {
        await adjustPoints(cur.userId, -BigInt(cur.points), 'ADMIN_DEDUCT', { kind: 'WHEEL_CORRECTION', refType: 'WheelReward', refId: cur.id, idempotencyKey: `wheel-revoke:${cur.id}`, actorId: req.user.id, note: `تصحيح نتيجة العجلة: ${reason}` }, tx)
          .catch((e) => { if (e.message === 'INSUFFICIENT_POINTS') throw new AppError('رصيد المستخدم أقل من النقاط المراد سحبها.', 409, 'INSUFFICIENT_POINTS'); throw e; });
        await move(['DELIVERED'], 'CANCELLED');
      } else if (['ACTIVE', 'PENDING'].includes(cur.status)) await move(['ACTIVE', 'PENDING'], 'CANCELLED');
      else throw new AppError('استبدال جائزة VIP مفعّلة يتم من قسم VIP (إلغاء أو تعديل الاشتراك) ثم منح الجائزة الصحيحة.', 409, 'REWARD_ACTION');
      correction = await R.deliverInTx(tx, { wheel, userId: cur.userId, prize, settings, now, source: 'CORRECTION', actor: req.user, reason, idempotencyKey: `wheel-correct:${cur.id}` });
      if (correction) await tx.wheelReward.update({ where: { id: correction.id }, data: { correctsId: cur.id } });
    } else {
      throw new AppError('إجراء غير معروف.', 400, 'REWARD_ACTION');
    }
    await tx.adminLog.create({ data: { actorId: req.user.id, action: `WHEEL_REWARD_${action}`, target: cur.userId, details: jsonSafe({ rewardId: cur.id, before: cur.status, reason, correctionId: correction ? correction.id : null }), ip: req.ip || '' } });
    return { reward: await tx.wheelReward.findUnique({ where: { id: cur.id } }), correction };
  });
  if (out.correction) await R.notifyReward(out.correction);
  res.json({ success: true, reward: R.rewardView(out.reward, now), correction: out.correction ? R.rewardView(out.correction, now) : null });
});

/**
 * GET /:wheel/spins/:id/audit — v1.8: replays the stored CSPRNG roll on the stored pool (ids + weights) and says
 * whether the recorded prize is exactly what the odds gave. Spin rows are append-only, so the audit cannot be edited.
 */
const spinAudit = asyncHandler(async (req, res) => {
  const wheel = wheelOf(req);
  const spin = await spinModelOf(wheel).findUnique({ where: { id: req.params.id } });
  if (!spin) throw new AppError('اللفة غير موجودة', 404, 'SPIN_NOT_FOUND');
  const check = R.verifyDrawAudit(spin.drawAudit, spin.prizeId);
  res.json({ success: true, spinId: spin.id, userId: spin.userId, prizeId: spin.prizeId, prizeLabel: spin.prizeLabel, createdAt: iso(spin.createdAt), audit: spin.drawAudit || null, verified: check.ok, reason: check.reason || null });
});

module.exports = {
  spinAudit,
  plans, prizesList, prizeCreate, prizeUpdate, prizeToggle, prizeDelete, oddsSave,
  participants, winners, winnersExport, userSummary, userGrant, rewardAction,
  _buildPrize: buildPrize,
};
