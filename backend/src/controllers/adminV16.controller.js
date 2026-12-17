/**
 * TIKBOZ v1.6 admin endpoints: links, maintenance & updates, e-mail, points, referrals, VIP, payments, audit.
 * Permissions are enforced by the router (one explicit permission per route) and, for the sensitive actions,
 * again here.
 */
const prisma = require('../config/db');
const { AppError } = require('../utils/errors');
const { asyncHandler } = require('../utils/helpers');
const { getSettings, updateSettings } = require('../services/appSettings.service');
const V16 = require('../services/settingsV16');
const maintenance = require('../services/maintenance.service');
const mailer = require('../services/mailer.service');
const emailLog = require('../services/emailLog.service');
const pointsAdmin = require('../services/pointsAdmin.service');
const referralAdmin = require('../services/referralAdmin.service');
const vip = require('../services/vip.service');
const payments = require('../services/payments.service');
const { notify } = require('../services/notifications.service');
const { checkLink } = require('../utils/linkCheck');
const { effectivePermissions, hasAdminPermission, ALL_PERMISSIONS } = require('../middleware/adminPermissions');
const { maskEmail } = require('../utils/emailAddress');

async function audit(actor, action, target, details) {
  await prisma.adminLog.create({ data: { actorId: actor.id, action, target: target || null, details: details || null, ip: actor.lastIp || '' } });
}
const big = (v) => (typeof v === 'bigint' ? v.toString() : v);

/* ------------------------------------------------------------------ me */
const me = asyncHandler(async (req, res) => {
  const u = req.user;
  res.json({ success: true, admin: { id: u.id, name: u.name, email: u.email, role: u.role }, permissions: effectivePermissions(u), allPermissions: ALL_PERMISSIONS });
});

/* ------------------------------------------------------------------ legal links */
const getLinks = asyncHandler(async (_req, res) => {
  const s = await getSettings();
  res.json({ success: true, links: { privacyUrl: s.app.privacyUrl, termsUrl: s.app.termsUrl, downloadUrl: s.app.downloadUrl, supportEmail: s.app.supportEmail }, defaults: { privacyUrl: V16.OFFICIAL_PRIVACY_URL, termsUrl: V16.OFFICIAL_TERMS_URL } });
});

const putLinks = asyncHandler(async (req, res) => {
  const b = req.body || {};
  const patch = { app: {} };
  for (const k of ['privacyUrl', 'termsUrl']) {
    if (b[k] === undefined) continue;
    if (b[k] !== '' && !V16.httpsUrl(b[k])) throw new AppError(`رابط غير صالح: ${k} (يجب أن يبدأ بـ https://)`, 400, 'BAD_URL');
    patch.app[k] = b[k];
  }
  const before = await getSettings();
  const s = await updateSettings(patch);
  await audit(req.user, 'SETTINGS_LINKS_UPDATE', null, { before: { privacyUrl: before.app.privacyUrl, termsUrl: before.app.termsUrl }, after: { privacyUrl: s.app.privacyUrl, termsUrl: s.app.termsUrl } });
  res.json({ success: true, links: { privacyUrl: s.app.privacyUrl, termsUrl: s.app.termsUrl } });
});

/** Preview a link before saving it (SSRF-safe). */
const checkLinkHandler = asyncHandler(async (req, res) => {
  const r = await checkLink(req.body && req.body.url);
  res.json({ success: true, result: r });
});

/* ------------------------------------------------------------------ maintenance + updates */
const getMaintenance = asyncHandler(async (_req, res) => {
  const s = await getSettings();
  res.json({ success: true, maintenance: s.app.maintenance, preview: maintenance.publicMaintenance(s.app.maintenance), features: V16.MAINTENANCE_FEATURES });
});

const putMaintenance = asyncHandler(async (req, res) => {
  const b = req.body || {};
  const before = (await getSettings()).app.maintenance;
  // exempt accounts are given by e-mail; ids are resolved now so the gate needs no lookup by e-mail
  let exemptUserIds = before.exemptUserIds;
  if (Array.isArray(b.exemptEmails)) {
    const emails = b.exemptEmails.map((e) => String(e).trim().toLowerCase()).filter(Boolean).slice(0, 50);
    const users = emails.length ? await prisma.user.findMany({ where: { email: { in: emails } }, select: { id: true } }) : [];
    exemptUserIds = users.map((u) => u.id);
  }
  const s = await updateSettings({ app: { maintenance: { ...b, exemptUserIds } } });
  maintenance.invalidate();
  const m = s.app.maintenance;
  await audit(req.user, m.enabled ? 'MAINTENANCE_ON' : 'MAINTENANCE_UPDATE', null, {
    enabled: m.enabled, wasEnabled: before.enabled, mode: m.mode, features: m.features, startsAt: m.startsAt, endsAt: m.endsAt,
    reasonAr: m.reasonAr, allowAdmins: m.allowAdmins, exempt: m.exemptEmails.length,
  });
  if (before.enabled && !m.enabled) await audit(req.user, 'MAINTENANCE_OFF', null, { endedAt: new Date().toISOString() });
  res.json({ success: true, maintenance: m, preview: maintenance.publicMaintenance(m) });
});

const maintenanceHistory = asyncHandler(async (_req, res) => {
  const rows = await prisma.adminLog.findMany({ where: { action: { in: ['MAINTENANCE_ON', 'MAINTENANCE_OFF', 'MAINTENANCE_UPDATE'] } }, orderBy: { createdAt: 'desc' }, take: 100, include: { actor: { select: { id: true, name: true, email: true } } } });
  res.json({ success: true, items: rows });
});

const getUpdates = asyncHandler(async (_req, res) => {
  const s = await getSettings();
  const releases = await prisma.appRelease.findMany({ orderBy: { build: 'desc' }, take: 50 });
  res.json({ success: true, updates: s.updates, releases });
});

const putUpdates = asyncHandler(async (req, res) => {
  const b = req.body || {};
  for (const k of ['playUrl', 'downloadUrl']) {
    if (b[k] && !V16.httpsUrl(b[k])) throw new AppError(`رابط غير صالح: ${k}`, 400, 'BAD_URL');
  }
  const hosts = Array.isArray(b.allowedHosts) ? b.allowedHosts : (await getSettings()).updates.allowedHosts;
  for (const k of ['playUrl', 'downloadUrl']) {
    if (b[k] && !V16.hostAllowed(V16.httpsUrl(b[k]), hosts.map((h) => String(h).toLowerCase()))) {
      throw new AppError(`النطاق غير مسموح لروابط التحديث: ${new URL(b[k]).hostname}. أضفه إلى النطاقات الموثوقة أولاً.`, 400, 'UPDATE_HOST_NOT_ALLOWED');
    }
  }
  const s = await updateSettings({ updates: b });
  maintenance.invalidate();
  await audit(req.user, 'UPDATES_SETTINGS', null, { latestVersion: s.updates.latestVersion, latestBuild: s.updates.latestBuild, minSupportedBuild: s.updates.minSupportedBuild, forceUpdate: s.updates.forceUpdate });
  res.json({ success: true, updates: s.updates });
});

/** Publish a release: history row + becomes the latest version of the update policy. */
const createRelease = asyncHandler(async (req, res) => {
  const b = req.body || {};
  const build = Number.parseInt(b.build, 10);
  if (!Number.isFinite(build) || build < 1) throw new AppError('رقم البناء (build) غير صالح', 400, 'BAD_BUILD');
  const version = String(b.version || '').trim().replace(/[^0-9A-Za-z.+-]/g, '');
  if (!version) throw new AppError('رقم الإصدار مطلوب', 400, 'BAD_VERSION');
  const current = await getSettings();
  const s = await updateSettings({ updates: { latestVersion: version, latestBuild: build, forceUpdate: Boolean(b.forceUpdate), minSupportedBuild: b.minSupportedBuild ?? current.updates.minSupportedBuild, notesAr: b.notesAr ?? '', notesEn: b.notesEn ?? '', notesFr: b.notesFr ?? '', ...(b.downloadUrl !== undefined ? { downloadUrl: b.downloadUrl } : {}), ...(b.playUrl !== undefined ? { playUrl: b.playUrl } : {}) } });
  let release;
  try {
    release = await prisma.appRelease.create({ data: { version, build, notesAr: b.notesAr || null, notesEn: b.notesEn || null, forceUpdate: Boolean(b.forceUpdate), minSupportedBuild: s.updates.minSupportedBuild, downloadUrl: s.updates.downloadUrl || null, playUrl: s.updates.playUrl || null, createdById: req.user.id } });
  } catch (err) {
    if (err && err.code === 'P2002') throw new AppError('هذا الرقم (build) منشور مسبقاً', 409, 'BUILD_EXISTS');
    throw err;
  }
  maintenance.invalidate();
  await audit(req.user, 'APP_RELEASE', release.id, { version, build, forceUpdate: release.forceUpdate });
  res.status(201).json({ success: true, release, updates: s.updates });
});

/* ------------------------------------------------------------------ e-mail */
const emailStatus = asyncHandler(async (_req, res) => {
  const st = mailer.providerStatus();
  const logs = await emailLog.list({ limit: 1 });
  res.json({ success: true, provider: st, last24h: logs.last24h });
});

const emailTest = asyncHandler(async (req, res) => {
  const to = String((req.body && req.body.to) || req.user.email || '').trim();
  try {
    const r = await mailer.sendTestEmail(to, { userId: req.user.id, refType: 'AdminTest', refId: req.user.id });
    await audit(req.user, 'EMAIL_TEST', null, { to: maskEmail(to), ok: true, providerMessageId: r && r.id ? String(r.id) : null });
    res.json({ success: true, sent: true, providerMessageId: r && r.id ? String(r.id) : null, note: 'أُرسلت الرسالة إلى مزود البريد. تحقق من وصولها في صندوق الوارد أو البريد المزعج: قبول المزود وحده ليس دليلاً على الوصول.' });
  } catch (err) {
    await audit(req.user, 'EMAIL_TEST', null, { to: maskEmail(to), ok: false, error: err.emailErrorCode || err.code });
    res.status(502).json({ success: false, sent: false, code: err.emailErrorCode || err.code || 'SEND_FAILED', message: mailer.classifyEmailError(err).message });
  }
});

const emailLogs = asyncHandler(async (req, res) => {
  res.json({ success: true, ...(await emailLog.list(req.query)) });
});

/* ------------------------------------------------------------------ points */
const pointsSearch = asyncHandler(async (req, res) => {
  res.json({ success: true, items: await pointsAdmin.searchUsers(req.query.q, req.query.limit) });
});
const pointsProfile = asyncHandler(async (req, res) => {
  res.json({ success: true, ...(await pointsAdmin.userPointsProfile(req.params.id)) });
});
const pointsAdjust = asyncHandler(async (req, res) => {
  const b = req.body || {};
  const r = await pointsAdmin.adjustUser({ userId: req.params.id, type: b.type, amount: b.amount, reason: b.reason, idempotencyKey: b.idempotencyKey, actor: req.user, expiresInDays: b.expiresInDays == null || b.expiresInDays === '' ? null : Number(b.expiresInDays), expiresAt: b.expiresAt || null });
  if (!r.duplicate && b.notify !== false) {
    const plus = !String(r.log.delta).startsWith('-');
    const until = r.expiresAt ? ` (صالحة حتى ${new Date(r.expiresAt).toISOString().slice(0, 10)})` : '';
    await notify(req.params.id, plus ? '🎁 نقاط من الإدارة' : '⚙️ تعديل رصيد', plus ? `تمت إضافة ${r.log.delta} نقطة إلى حسابك${until}.` : `تم خصم ${String(r.log.delta).slice(1)} نقطة من حسابك. السبب: ${String(b.reason || '').slice(0, 120)}`, 'reward').catch(() => {});
  }
  res.json({ success: true, ...r });
});
const pointsBulkPreview = asyncHandler(async (req, res) => {
  res.json({ success: true, preview: await pointsAdmin.previewBatch(req.body || {}) });
});
const pointsBulkCreate = asyncHandler(async (req, res) => {
  const b = req.body || {};
  const r = await pointsAdmin.createBatch({ audience: b.audience, amount: b.amount, reason: b.reason, idempotencyKey: b.idempotencyKey, confirm: b.confirm, actor: req.user });
  res.status(r.duplicate ? 200 : 201).json({ success: true, duplicate: r.duplicate, background: Boolean(r.background), batch: { ...r.batch, amount: big(r.batch.amount), totalPoints: big(r.batch.totalPoints) } });
});
const pointsBatches = asyncHandler(async (req, res) => {
  res.json({ success: true, items: await pointsAdmin.listBatches(req.query.limit) });
});
const pointsBatch = asyncHandler(async (req, res) => {
  const b = await prisma.pointBatch.findUnique({ where: { id: req.params.id } });
  if (!b) throw new AppError('الدفعة غير موجودة', 404, 'BATCH_NOT_FOUND');
  res.json({ success: true, batch: { ...b, amount: big(b.amount), totalPoints: big(b.totalPoints) } });
});
const pointsBatchResume = asyncHandler(async (req, res) => {
  const b = await pointsAdmin.processBatch(req.params.id);
  await audit(req.user, 'POINTS_BULK_RESUME', b.id, { status: b.status });
  res.json({ success: true, batch: { ...b, amount: big(b.amount), totalPoints: big(b.totalPoints) } });
});
const pointsLedger = asyncHandler(async (req, res) => {
  res.json({ success: true, ...(await pointsAdmin.ledger(req.query)) });
});
/** v1.8: GET /points/ledger/export — the ledger as CSV (same filters), audited. */
const pointsLedgerExport = asyncHandler(async (req, res) => {
  const { csv, rows } = await pointsAdmin.ledgerCsv(req.query || {});
  await audit(req.user, 'POINTS_LEDGER_EXPORT', null, { rows, filters: req.query || {} });
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="tikboz-points-ledger-${new Date().toISOString().slice(0, 10)}.csv"`);
  res.send(csv);
});

/**
 * v1.8: GET/PUT /points/settings — every points value of the app in one place (saved in the database, applied at
 * once): starting balance, referral points, wheel / task / VIP rewards and the admin points policy.
 */
function rewardsView(s) {
  return {
    rewards: { signupBonusPoints: s.rewards.signupBonusPoints, referralBonusPoints: s.rewards.referralBonusPoints, referralNewUserBonusPoints: s.rewards.referralNewUserBonusPoints, loginRewardPoints: s.rewards.loginRewardPoints, pointsPerRewardedAd: s.rewards.pointsPerRewardedAd, dailyRewardAdsLimit: s.rewards.dailyRewardAdsLimit },
    taskBonus: s.taskBonus,
    vipRewards: s.vipPro.rewards || {},
    pointsPolicy: s.pointsPolicy,
  };
}
const getPointsSettings = asyncHandler(async (_req, res) => {
  res.json({ success: true, ...rewardsView(await getSettings()) });
});
const putPointsSettings = asyncHandler(async (req, res) => {
  const b = req.body || {};
  const before = rewardsView(await getSettings());
  const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o && o[k] !== undefined).map((k) => [k, o[k]]));
  const patch = {};
  if (b.rewards) patch.rewards = pick(b.rewards, ['signupBonusPoints', 'referralBonusPoints', 'referralNewUserBonusPoints', 'loginRewardPoints', 'pointsPerRewardedAd', 'dailyRewardAdsLimit']);
  if (b.taskBonus) patch.taskBonus = b.taskBonus;
  if (b.vipRewards) patch.vipPro = { rewards: pick(b.vipRewards, ['dailyPoints', 'loginPoints', 'renewalPoints', 'grantGiftPoints']) };
  if (b.pointsPolicy) patch.pointsPolicy = pick(b.pointsPolicy, ['minAdjust', 'maxAdjust', 'maxBalance', 'defaultExpiryDays']);
  for (const [k, v] of Object.entries({ ...(patch.rewards || {}), ...((patch.vipPro && patch.vipPro.rewards) || {}), ...(patch.pointsPolicy || {}) })) {
    if (!/^\d{1,13}$/.test(String(v).trim())) throw new AppError(`قيمة غير صالحة: ${k}`, 400, 'POINTS_SETTINGS_INVALID');
  }
  const after = rewardsView(await updateSettings(patch));
  await audit(req.user, 'POINTS_SETTINGS_UPDATE', null, { before, after });
  res.json({ success: true, ...after });
});

const getTaskBonus = asyncHandler(async (_req, res) => {
  const s = await getSettings();
  res.json({ success: true, taskBonus: s.taskBonus, vipPlans: (s.vipPro.plans || []).map((p) => ({ key: p.key, name: p.name, bonusPerTask: p.bonusPerTask })) });
});
const putTaskBonus = asyncHandler(async (req, res) => {
  const before = (await getSettings()).taskBonus;
  const s = await updateSettings({ taskBonus: req.body || {} });
  await audit(req.user, 'TASK_BONUS_UPDATE', null, { before, after: s.taskBonus });
  res.json({ success: true, taskBonus: s.taskBonus });
});

/* ------------------------------------------------------------------ referrals */
const referralView = asyncHandler(async (req, res) => {
  res.json({ success: true, ...(await referralAdmin.adminView(req.params.id)) });
});
const referralAdjust = asyncHandler(async (req, res) => {
  const b = req.body || {};
  if (String(b.op || '').toUpperCase() === 'RESET' && !hasAdminPermission(req.user, 'referrals_reset')) {
    throw new AppError('Missing admin permission: referrals_reset', 403, 'ADMIN_PERMISSION_DENIED');
  }
  const r = await referralAdmin.adjust({ userId: req.params.id, op: b.op, amount: b.amount, reason: b.reason, countsForRewards: b.countsForRewards, idempotencyKey: b.idempotencyKey, confirm: b.confirm, actor: req.user });
  res.json({ success: true, duplicate: r.duplicate, adjustment: { ...r.adjustment, rewardPoints: big(r.adjustment.rewardPoints) }, stats: r.stats || null });
});
const referralAdjustments = asyncHandler(async (req, res) => {
  res.json({ success: true, ...(await referralAdmin.listAdjustments(req.query)) });
});
const getReferralProgram = asyncHandler(async (_req, res) => {
  const s = await getSettings();
  res.json({ success: true, referralProgram: s.referralProgram, referralBonusPoints: s.rewards.referralBonusPoints, referralNewUserBonusPoints: s.rewards.referralNewUserBonusPoints });
});
const putReferralProgram = asyncHandler(async (req, res) => {
  const b = req.body || {};
  const patch = { referralProgram: b.referralProgram || {} };
  if (b.referralBonusPoints !== undefined || b.referralNewUserBonusPoints !== undefined) {
    patch.rewards = {};
    if (b.referralBonusPoints !== undefined) patch.rewards.referralBonusPoints = b.referralBonusPoints;
    if (b.referralNewUserBonusPoints !== undefined) patch.rewards.referralNewUserBonusPoints = b.referralNewUserBonusPoints;
  }
  const s = await updateSettings(patch);
  await audit(req.user, 'REFERRAL_PROGRAM_UPDATE', null, { referralProgram: s.referralProgram, referralBonusPoints: s.rewards.referralBonusPoints });
  res.json({ success: true, referralProgram: s.referralProgram, referralBonusPoints: s.rewards.referralBonusPoints, referralNewUserBonusPoints: s.rewards.referralNewUserBonusPoints });
});

/* ------------------------------------------------------------------ VIP */
const vipSubscribers = asyncHandler(async (req, res) => {
  res.json({ success: true, ...(await vip.listSubscribers(req.query)) });
});
const vipUser = asyncHandler(async (req, res) => {
  const user = await prisma.user.findUnique({ where: { id: req.params.id }, select: { id: true, name: true, email: true, vipProUntil: true, vipPlanKey: true, points: true } });
  if (!user) throw new AppError('المستخدم غير موجود', 404, 'USER_NOT_FOUND');
  const [status, history] = await Promise.all([
    vip.statusFor(user),
    prisma.vipSubscription.findMany({ where: { userId: user.id }, orderBy: { createdAt: 'desc' }, take: 50 }),
  ]);
  res.json({ success: true, user: { ...user, points: big(user.points) }, status, history: history.map(({ notes, tokenEnc: _t, ...h }) => ({ ...h, remainingMs: h.remainingMs == null ? null : String(h.remainingMs) })) });
});
const vipAction = asyncHandler(async (req, res) => {
  const b = req.body || {};
  const action = String(b.action || '').toUpperCase();
  const userId = req.params.id;
  let out;
  if (['GRANT', 'GIFT', 'EXTEND', 'RENEW', 'SET_PERIOD'].includes(action)) {
    const kind = { GRANT: 'ADMIN_GRANT', GIFT: 'GIFT', EXTEND: 'EXTENSION', RENEW: 'RENEWAL', SET_PERIOD: 'ADMIN_GRANT' }[action];
    out = await vip.grant({ userId, planKey: b.planKey || null, days: action === 'SET_PERIOD' ? undefined : b.days, endAt: action === 'SET_PERIOD' ? b.endAt : (b.endAt || undefined), startAt: b.startAt, kind, priceCents: 0, note: b.note, actor: req.user });
    await notify(userId, '👑 VIP', `تم تفعيل VIP حتى ${new Date(out.user.vipProUntil).toISOString().slice(0, 10)}.`, 'success').catch(() => {});
  } else if (action === 'SUSPEND') {
    out = await vip.suspend({ userId, reason: b.reason, actor: req.user });
    await notify(userId, 'VIP', 'تم إيقاف اشتراك VIP مؤقتاً. تواصل مع الدعم للمزيد.', 'warning').catch(() => {});
  } else if (action === 'RESUME') {
    out = await vip.resume({ userId, actor: req.user });
    await notify(userId, '👑 VIP', 'تم استئناف اشتراك VIP الخاص بك.', 'success').catch(() => {});
  } else if (action === 'CANCEL') {
    out = await vip.cancel({ userId, reason: b.reason, actor: req.user });
    await notify(userId, 'VIP', 'تم إلغاء اشتراك VIP.', 'warning').catch(() => {});
  } else {
    throw new AppError('إجراء VIP غير معروف', 400, 'VIP_BAD_ACTION');
  }
  const user = await prisma.user.findUnique({ where: { id: userId } });
  res.json({ success: true, status: await vip.statusFor(user), rewards: out.rewards || [] });
});
const getVipSettings = asyncHandler(async (_req, res) => {
  const s = await getSettings();
  res.json({ success: true, vipPro: s.vipPro, taskBonus: s.taskBonus });
});
const putVipSettings = asyncHandler(async (req, res) => {
  const b = req.body || {};
  const patch = { vipPro: {} };
  for (const k of ['enabled', 'currency', 'priorityBoost', 'rewards', 'plans']) if (b[k] !== undefined) patch.vipPro[k] = b[k];
  if (Array.isArray(b.plans) && !b.plans.length) throw new AppError('أضف باقة VIP واحدة على الأقل', 400, 'VIP_PLANS_EMPTY');
  if (Array.isArray(b.plans)) {
    const keys = b.plans.map((p) => String((p && p.key) || ''));
    if (new Set(keys).size !== keys.length) throw new AppError('مفتاح كل باقة يجب أن يكون فريداً', 400, 'VIP_PLAN_DUP');
  }
  const s = await updateSettings(patch);
  await audit(req.user, 'VIP_SETTINGS_UPDATE', null, { enabled: s.vipPro.enabled, plans: s.vipPro.plans.map((p) => ({ key: p.key, priceCents: p.priceCents, durationDays: p.durationDays, enabled: p.enabled })), rewards: s.vipPro.rewards });
  res.json({ success: true, vipPro: s.vipPro });
});

/* ------------------------------------------------------------------ payments */
/** v1.8: Google Play Billing is the only payment method — this shows its server configuration (no secrets). */
const getPaymentMethods = asyncHandler(async (_req, res) => {
  const s = await getSettings();
  const env = require('../config/env');
  const gp = require('../services/googlePlay.service');
  res.json({
    success: true,
    payments: s.payments,
    providers: {
      google_play: {
        configured: gp.isConfigured(), packageName: env.GOOGLE_PLAY_PACKAGE_NAME,
        rtdn: { configured: Boolean(env.GOOGLE_PLAY_RTDN_AUDIENCE || env.GOOGLE_PLAY_RTDN_TOKEN), mode: env.GOOGLE_PLAY_RTDN_AUDIENCE ? 'oidc' : (env.GOOGLE_PLAY_RTDN_TOKEN ? 'token' : null), endpoint: `${env.APP_URL}/api/billing/google-play/rtdn` },
      },
    },
    removed: ['manual_transfer', 'paypal', 'binance_pay', 'redotpay', 'baridimob', 'usdt_trc20'],
  });
});
/** v1.8: other payment methods were removed: nothing can be re-enabled from the panel. */
const putPaymentMethods = asyncHandler(async () => {
  throw new AppError('طرق الدفع الأخرى أُزيلت. Google Play هو طريقة الدفع الوحيدة.', 410, 'PAYMENT_METHOD_REMOVED');
});
/**
 * v1.9: every product the server sells, with its state in Play Console (ACTIVE / INACTIVE / MISSING): a product is
 * offered in the app only when it is ACTIVE there. Prices in TIKBOZ are reference prices; the buyer pays the price
 * set in Play Console (shown in the app from Google Play).
 */
const playCatalogStatus = asyncHandler(async (req, res) => {
  const gp = require('../services/googlePlay.service');
  const store = await gp.playProducts({ force: req.method === 'POST' });
  const byId = new Map((store.products || []).map((p) => [p.productId, p]));
  const state = (id) => (store.all ? 'UNKNOWN' : !store.checked && !store.products.length ? 'UNKNOWN' : byId.has(id) ? (byId.get(id).active ? 'ACTIVE' : 'INACTIVE') : 'MISSING');
  const s = await getSettings();
  const [packages, offers] = await Promise.all([
    prisma.pointPackage.findMany({ orderBy: [{ isActive: 'desc' }, { sortOrder: 'asc' }] }),
    prisma.offer.findMany({ where: { playProductId: { not: null } }, orderBy: [{ isActive: 'desc' }, { sortOrder: 'asc' }] }),
  ]);
  const rows = [
    ...packages.map((p) => ({ kind: 'points', id: p.id, productId: p.slug, name: p.name, priceCents: p.priceCents, points: String(BigInt(p.points) + BigInt(p.bonusPoints)), enabled: p.isActive })),
    ...offers.map((o) => ({ kind: 'offer', id: o.id, productId: o.playProductId, name: o.title, priceCents: o.newPriceCents, points: o.pointsOverride != null ? String(o.pointsOverride) : null, enabled: o.isActive, endsAt: o.endsAt, maxClaimsPerUser: o.maxClaimsPerUser })),
    ...(s.vipPro?.plans || []).map((p) => ({ kind: 'vip', id: p.key, productId: p.productId || p.key, name: p.name, priceCents: p.priceCents, period: p.period, bonusPerTask: p.bonusPerTask, enabled: p.enabled !== false })),
  ].map((r) => ({ ...r, play: state(r.productId), playStates: byId.has(r.productId) ? byId.get(r.productId).states : [], onSale: r.enabled && (store.all || store.active.has(r.productId)) }));
  const known = new Set(rows.map((r) => r.productId));
  res.json({
    success: true, configured: gp.isConfigured(), checked: Boolean(store.checked), stale: Boolean(store.stale), error: store.error || null,
    checkedAt: store.at ? new Date(store.at).toISOString() : null,
    rows, unusedInPlay: (store.products || []).filter((p) => !known.has(p.productId)).map((p) => ({ productId: p.productId, type: p.type, active: p.active })),
  });
});

/** v1.9: re-reads ONE Google Play subscription from Google now (admin "sync"). */
const playSubscriptionSync = asyncHandler(async (req, res) => {
  const gp = require('../services/googlePlay.service');
  const row = await prisma.vipSubscription.findUnique({ where: { id: req.params.id } });
  if (!row || row.method !== 'google_play') throw new AppError('اشتراك Google Play غير موجود', 404, 'PLAY_SUBSCRIPTION_NOT_FOUND');
  const token = gp.openToken(row.tokenEnc);
  if (!token) throw new AppError('رمز الشراء غير محفوظ لهذا الاشتراك (أقدم من v1.9): يُحدَّث عند «استعادة المشتريات» من التطبيق أو بإشعار Google.', 409, 'PLAY_TOKEN_UNAVAILABLE');
  const out = await gp.syncSubscriptionToken(token);
  await prisma.adminLog.create({ data: { actorId: req.user.id, action: 'PLAY_SUBSCRIPTION_SYNC', target: row.userId, details: { subscriptionId: row.id, status: out.status || null }, ip: req.user.lastIp || '' } });
  res.json({ success: true, ...out });
});

/** v1.9: runs the Google Play sweep now (subscriptions due + refunds since the last run). */
/** v1.9: can the server's Google Play key verify purchases and read refunds? (read-only, admin) */
const playPermissions = asyncHandler(async (req, res) => {
  res.json({ success: true, ...(await require('../services/googlePlay.service').permissionCheck()) });
});

const playSweep = asyncHandler(async (req, res) => {
  const gp = require('../services/googlePlay.service');
  const out = await gp.sweep(new Date(), { force: true });
  await prisma.adminLog.create({ data: { actorId: req.user.id, action: 'PLAY_SWEEP', target: 'google_play', details: out, ip: req.user.lastIp || '' } });
  res.json({ success: true, ...out });
});

const paymentTransactions = asyncHandler(async (req, res) => {
  res.json({ success: true, ...(await payments.listTransactions(req.query)) });
});
const paymentAction = asyncHandler(async (req, res) => {
  const b = req.body || {};
  const action = String(b.action || '').toUpperCase();
  let out;
  if (action === 'APPROVE') out = await payments.approve(req.params.id, { actor: req.user, allowFromRejected: true, note: 'Manual approval (payments)' });
  else if (action === 'REFUND') {
    if (String(b.confirm || '') !== 'REFUND') throw new AppError('اكتب REFUND لتأكيد الاسترجاع', 400, 'REFUND_CONFIRM_REQUIRED');
    out = await payments.refund(req.params.id, { actor: req.user, reason: b.reason, source: 'admin' });
  } else if (['FAIL', 'CANCEL', 'REJECT'].includes(action)) out = { purchase: await payments.close(req.params.id, { FAIL: 'FAILED', CANCEL: 'CANCELLED', REJECT: 'REJECTED' }[action], { actor: req.user, reason: b.reason }) };
  else throw new AppError('إجراء غير معروف', 400, 'PAYMENT_BAD_ACTION');
  const p = out.purchase;
  res.json({ success: true, purchase: { id: p.id, status: p.status, pointsGiven: big(p.pointsGiven), refundShortfall: big(p.refundShortfall || 0n) }, credited: out.credited, reversed: out.reversed, shortfall: out.shortfall });
});
const paymentEvents = asyncHandler(async (_req, res) => {
  const rows = await prisma.paymentEvent.findMany({ orderBy: { createdAt: 'desc' }, take: 100 });
  res.json({ success: true, items: rows });
});

/* ------------------------------------------------------------------ audit */
const auditLog = asyncHandler(async (req, res) => {
  const take = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200);
  const skip = (Math.max(Number(req.query.page) || 1, 1) - 1) * take;
  const where = {};
  if (req.query.action) where.action = { contains: String(req.query.action).toUpperCase() };
  if (req.query.actorId) where.actorId = String(req.query.actorId);
  if (req.query.target) where.target = String(req.query.target);
  const [items, total] = await Promise.all([
    prisma.adminLog.findMany({ where, orderBy: { createdAt: 'desc' }, take, skip, include: { actor: { select: { id: true, name: true, email: true, role: true } } } }),
    prisma.adminLog.count({ where }),
  ]);
  res.json({ success: true, items, total });
});

module.exports = { playCatalogStatus, playPermissions, playSubscriptionSync, playSweep,
  me, getLinks, putLinks, checkLinkHandler,
  getMaintenance, putMaintenance, maintenanceHistory, getUpdates, putUpdates, createRelease,
  emailStatus, emailTest, emailLogs,
  pointsLedgerExport, getPointsSettings, putPointsSettings,
  pointsSearch, pointsProfile, pointsAdjust, pointsBulkPreview, pointsBulkCreate, pointsBatches, pointsBatch, pointsBatchResume, pointsLedger, getTaskBonus, putTaskBonus,
  referralView, referralAdjust, referralAdjustments, getReferralProgram, putReferralProgram,
  vipSubscribers, vipUser, vipAction, getVipSettings, putVipSettings,
  getPaymentMethods, putPaymentMethods, paymentTransactions, paymentAction, paymentEvents,
  auditLog,
};
