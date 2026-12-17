/**
 * Google Play Billing (TIKBOZ v1.8) — the ONLY way to pay in TIKBOZ.
 *
 * Trust model: the app never decides anything. It sends the purchase token it got from Google Play; the server
 * asks the Google Play Developer API (Android Publisher v3) what that token really is, and only then credits
 * points or activates VIP. Every token is stored as a SHA-256 hash (never the raw token) and is UNIQUE per
 * kind, so a token can be credited once, to one account.
 *
 *  - Points packages / offers: one-time ("in-app") consumable products. After the grant the server CONSUMES the
 *    purchase (it can be bought again) — consume also acknowledges it, so Google never auto-refunds it.
 *  - VIP: auto-renewing subscriptions read with purchases.subscriptionsv2. The period (start/end), state,
 *    auto-renew flag and order id are stored on the VipSubscription row (source = PLAY); renewals, cancellations,
 *    grace / on-hold, pauses, expiry and revocations arrive by Real-time developer notifications (RTDN) and are
 *    always re-read from Google (a notification body is never trusted by itself).
 *  - Refunds / chargebacks: voidedPurchaseNotification -> points taken back (payments.refund) or VIP revoked.
 *  - Account binding: the app sets obfuscatedAccountId = billingAccountId(user) when it opens the purchase; a
 *    token bought for another TIKBOZ account is refused.
 *
 * Secrets (service account JSON, RTDN token) live only in the server environment — never in the app.
 */
const crypto = require('node:crypto');
const prisma = require('../config/db');
const env = require('../config/env');
const { AppError } = require('../utils/errors');
const { adjustPoints } = require('./points.service');
const { getSettings } = require('./appSettings.service');
const vip = require('./vip.service');
const payments = require('./payments.service');

const PROVIDER = 'google_play';
const ENTITLED_STATES = ['SUBSCRIPTION_STATE_ACTIVE', 'SUBSCRIPTION_STATE_IN_GRACE_PERIOD', 'SUBSCRIPTION_STATE_CANCELED'];
const HOLD_STATES = ['SUBSCRIPTION_STATE_ON_HOLD', 'SUBSCRIPTION_STATE_PAUSED'];
const MAX_TOKEN = 5000;

const sha256 = (v) => crypto.createHash('sha256').update(String(v)).digest('hex');
const tokenHash = (purchaseToken) => sha256(purchaseToken);
/** The value the app passes as obfuscatedAccountId: not the user id itself (Google's guidance), 64 hex chars. */
const billingAccountId = (userId) => sha256(`tikboz:${userId}`);

/* ------------------------------------------------------------------ Google Play Developer API client */

/** The key as downloaded from Google Cloud (JSON), or the same JSON base64-encoded (as some secret stores keep it). */
function parseServiceAccount(raw) {
  const text = String(raw || '').trim();
  if (!text) return null;
  try { return JSON.parse(text.startsWith('{') ? text : Buffer.from(text, 'base64').toString('utf8')); } catch { return null; }
}

function serviceAccount() {
  if (!env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON) {
    throw new AppError('لم يتم إعداد التحقق من Google Play على الخادم.', 503, 'GOOGLE_PLAY_NOT_CONFIGURED');
  }
  const account = parseServiceAccount(env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON);
  if (!account || !account.client_email || !account.private_key) {
    throw new AppError('إعداد حساب خدمة Google Play غير صالح.', 503, 'GOOGLE_PLAY_CONFIG_INVALID');
  }
  return account;
}

let cachedToken = null; // { value, exp }
async function accessToken() {
  if (cachedToken && cachedToken.exp > Date.now() + 120000) return cachedToken.value;
  const account = serviceAccount();
  const now = Math.floor(Date.now() / 1000);
  const b64 = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');
  const unsigned = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({ iss: account.client_email, scope: 'https://www.googleapis.com/auth/androidpublisher', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 })}`;
  const signature = crypto.createSign('RSA-SHA256').update(unsigned).sign(account.private_key, 'base64url');
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${unsigned}.${signature}` }),
    signal: AbortSignal.timeout(10000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) throw new AppError('تعذر الحصول على صلاحية Google Play. راجع صلاحيات حساب الخدمة في Play Console.', 503, 'GOOGLE_PLAY_AUTH_FAILED');
  cachedToken = { value: data.access_token, exp: Date.now() + (Number(data.expires_in) || 3600) * 1000 };
  return cachedToken.value;
}

const API = 'https://androidpublisher.googleapis.com/androidpublisher/v3/applications';
async function call(method, path, { query = null, body = undefined } = {}) {
  const token = await accessToken();
  const qs = query ? `?${new URLSearchParams(query)}` : '';
  const res = await fetch(`${API}/${encodeURIComponent(env.GOOGLE_PLAY_PACKAGE_NAME)}${path}${qs}`, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15000),
  });
  if (res.status === 404 || res.status === 410) return null; // unknown / expired token
  const text = await res.text();
  if (!res.ok) {
    const err = new AppError(`Google Play API ${res.status}`, res.status >= 500 ? 502 : 400, 'GOOGLE_PLAY_API_ERROR');
    err.data = { status: res.status };
    throw err;
  }
  return text ? JSON.parse(text) : {};
}
const enc = encodeURIComponent;

const googleApi = {
  getProduct: (productId, purchaseToken) => call('GET', `/purchases/products/${enc(productId)}/tokens/${enc(purchaseToken)}`),
  consumeProduct: (productId, purchaseToken) => call('POST', `/purchases/products/${enc(productId)}/tokens/${enc(purchaseToken)}:consume`, { body: {} }),
  acknowledgeProduct: (productId, purchaseToken) => call('POST', `/purchases/products/${enc(productId)}/tokens/${enc(purchaseToken)}:acknowledge`, { body: {} }),
  getSubscription: (purchaseToken) => call('GET', `/purchases/subscriptionsv2/tokens/${enc(purchaseToken)}`),
  acknowledgeSubscription: (productId, purchaseToken) => call('POST', `/purchases/subscriptions/${enc(productId)}/tokens/${enc(purchaseToken)}:acknowledge`, { body: {} }),
  /** v1.9: the store products in Play Console with their state (monetization API, read-only). */
  listCatalog: async () => {
    const pages = async (path, key) => {
      const out = [];
      let pageToken = null;
      for (let i = 0; i < 20; i++) {
        const page = await call('GET', path, { query: { pageSize: '1000', ...(pageToken ? { pageToken } : {}) } });
        out.push(...((page && page[key]) || []));
        pageToken = page && page.nextPageToken;
        if (!pageToken) break;
      }
      return out;
    };
    const [otp, subs] = await Promise.all([pages('/oneTimeProducts', 'oneTimeProducts'), pages('/subscriptions', 'subscriptions')]);
    return {
      inapp: otp.map((p) => ({ productId: p.productId, active: (p.purchaseOptions || []).some((o) => o.state === 'ACTIVE'), states: (p.purchaseOptions || []).map((o) => o.state) })),
      subs: subs.map((p) => ({ productId: p.productId, active: (p.basePlans || []).some((b) => b.state === 'ACTIVE'), states: (p.basePlans || []).map((b) => `${b.basePlanId}:${b.state}`) })),
    };
  },
  /** Voided purchases (refunds, chargebacks, revocations) since startTimeMs, subscriptions included. */
  listVoided: async (startTimeMs) => {
    const out = [];
    let pageToken = null;
    for (let i = 0; i < 10; i++) {
      const page = await call('GET', '/purchases/voidedpurchases', { query: { startTime: String(startTimeMs), type: '1', maxResults: '1000', ...(pageToken ? { token: pageToken } : {}) } });
      out.push(...((page && page.voidedPurchases) || []));
      pageToken = page && page.tokenPagination && page.tokenPagination.nextPageToken;
      if (!pageToken) break;
    }
    return out;
  },
};

let api = googleApi;
/** Tests only: replaces the Google Play Developer API client (pass null to restore the real one). */
function setApiClient(client) { api = client || googleApi; cachedToken = null; availCache = null; lastSweep = 0; }
function isConfigured() {
  if (api !== googleApi) return true;
  const a = parseServiceAccount(env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON);
  return Boolean(a && a.client_email && a.private_key);
}

/**
 * v1.9: what the server's service account may do, with harmless read calls (a made-up purchase token is never valid:
 * Google answers 400/404 when the account may look, 401/403 when it may not). Never throws, never writes.
 */
async function permissionCheck() {
  const out = { configured: isConfigured(), packageName: env.GOOGLE_PLAY_PACKAGE_NAME, ok: false, checks: [] };
  if (!out.configured) return { ...out, error: 'GOOGLE_PLAY_SERVICE_ACCOUNT_JSON is missing or not a service-account key' };
  const account = parseServiceAccount(env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON) || {};
  out.serviceAccountDomain = String(account.client_email || '').split('@')[1] || null;
  const fake = 'tikboz-permission-check-not-a-real-token';
  const check = async (name, needs, fn) => {
    const r = { name, needs };
    try { await fn(); r.result = 'ALLOWED'; } catch (e) {
      const status = (e && e.data && e.data.status) || (e && e.statusCode) || null;
      if (status === 400) r.result = 'ALLOWED';
      else if (status === 401 || status === 403) r.result = 'DENIED';
      else { r.result = 'ERROR'; r.error = (e && e.code) || String(e && e.message || e); }
      if (status) r.httpStatus = status;
    }
    out.checks.push(r);
  };
  await check('read store products', 'View app information', () => api.listCatalog());
  await check('verify a one-time purchase', 'Manage orders and subscriptions', () => api.getProduct('points_100k', fake));
  await check('verify a subscription', 'Manage orders and subscriptions', () => api.getSubscription(fake));
  await check('read refunds (voided purchases)', 'View financial data', () => api.listVoided(Date.now() - 60 * 60 * 1000));
  out.ok = out.checks.every((c) => c.result === 'ALLOWED');
  return out;
}

/* ------------------------------------------------------------------ purchase token at rest (v1.9) */

// The raw token is needed to ask Google about a subscription later (renewal, expiry, cancellation) without waiting
// for a notification. It is stored encrypted (AES-256-GCM); the lookup key stays the SHA-256 hash.
function tokenKey() {
  const secret = env.PLAY_TOKEN_KEY || env.JWT_REFRESH_SECRET;
  return crypto.createHash('sha256').update(`tikboz-play-token:${secret}`).digest();
}
function sealToken(token) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', tokenKey(), iv);
  const enc = Buffer.concat([c.update(String(token), 'utf8'), c.final()]);
  return `v1.${iv.toString('base64url')}.${c.getAuthTag().toString('base64url')}.${enc.toString('base64url')}`;
}
function openToken(sealed) {
  try {
    const [v, iv, tag, enc] = String(sealed || '').split('.');
    if (v !== 'v1') return null;
    const d = crypto.createDecipheriv('aes-256-gcm', tokenKey(), Buffer.from(iv, 'base64url'));
    d.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([d.update(Buffer.from(enc, 'base64url')), d.final()]).toString('utf8');
  } catch (_) { return null; }
}

/* ------------------------------------------------------------------ catalog */

function vipPlanProducts(plan) {
  const ids = [String(plan.productId || plan.key)];
  for (const v of Object.values(plan.discountProducts || {})) if (v) ids.push(String(v));
  return ids;
}

/* ------------------------------------------------------------------ store availability (v1.9) */

const AVAIL_TTL_MS = 10 * 60 * 1000;      // re-read Play Console every 10 minutes
const AVAIL_STALE_MS = 24 * 3600 * 1000;  // a failed refresh keeps the last good answer for 24 h
let availCache = null;

/**
 * Which store products are ACTIVE in Play Console (a one-time product with an active purchase option, a
 * subscription with an active base plan). Fail closed: when the server cannot read Play Console (no service
 * account, API error and no recent answer) no product is offered for sale.
 */
async function playProducts({ force = false } = {}) {
  if (typeof api.listCatalog !== 'function') return { checked: false, all: true, active: new Set(), products: [] }; // test doubles
  if (!isConfigured()) return { checked: false, all: false, active: new Set(), products: [], error: 'GOOGLE_PLAY_NOT_CONFIGURED' };
  if (!force && availCache && Date.now() - availCache.at < AVAIL_TTL_MS) return availCache;
  try {
    const r = await api.listCatalog();
    const products = [...r.inapp.map((x) => ({ ...x, type: 'inapp' })), ...r.subs.map((x) => ({ ...x, type: 'subs' }))];
    availCache = { checked: true, all: false, at: Date.now(), active: new Set(products.filter((x) => x.active).map((x) => x.productId)), products };
    return availCache;
  } catch (err) {
    if (availCache && Date.now() - availCache.at < AVAIL_STALE_MS) return { ...availCache, stale: true, error: err.code || err.message };
    return { checked: false, all: false, at: Date.now(), active: new Set(), products: [], error: err.code || err.message };
  }
}
function resetAvailability() { availCache = null; }

/** What the app may buy, with the Play product ids (the price shown comes from Google Play itself). */
async function catalog(userId) {
  const settings = await getSettings();
  const [packages, offers] = await Promise.all([
    prisma.pointPackage.findMany({ where: { isActive: true }, orderBy: [{ sortOrder: 'asc' }, { priceCents: 'asc' }] }),
    prisma.offer.findMany({ where: { isActive: true, playProductId: { not: null } }, select: { id: true, playProductId: true } }),
  ]);
  const plans = (settings.vipPro?.plans || []).filter((p) => p && p.enabled !== false);
  const store = await playProducts();
  // only what is configured on the server AND active in Play Console is offered (v1.9)
  const sellable = (id) => store.all || store.active.has(id);
  const inapp = [...packages.filter((p) => p.slug).map((p) => p.slug), ...offers.map((o) => o.playProductId)];
  const subs = [...new Set(plans.flatMap(vipPlanProducts))];
  return {
    configured: isConfigured(),
    packageName: env.GOOGLE_PLAY_PACKAGE_NAME,
    billingAccountId: userId ? billingAccountId(userId) : null,
    inapp: inapp.filter(sellable),
    subs: subs.filter(sellable),
    unavailable: [...inapp, ...subs].filter((id) => !sellable(id)),
    storeChecked: Boolean(store.checked || store.all),
  };
}

/* ------------------------------------------------------------------ one-time products (points) */

/**
 * v1.9: an offer is credited only while it is on sale for this user: active, inside its dates (1 h of grace for a
 * purchase started just before the end), for this user when targeted, and under its per-user limit. Otherwise the
 * purchase is refused and left unacknowledged, so Google Play refunds it automatically.
 */
const OFFER_GRACE_MS = 60 * 60 * 1000;
async function assertOfferOnSale(client, offer, userId, now = new Date()) {
  const t = now.getTime();
  const off = !offer.isActive || (offer.startsAt && offer.startsAt.getTime() > t) || (offer.endsAt && offer.endsAt.getTime() + OFFER_GRACE_MS < t)
    || (offer.targetUserId && offer.targetUserId !== userId);
  if (off) throw new AppError('هذا العرض لم يعد متاحاً لحسابك. لم تُخصم أي نقاط، وسيُعيد Google Play المبلغ تلقائياً.', 409, 'OFFER_NOT_AVAILABLE');
  if (offer.maxClaimsPerUser != null) {
    const used = await client.purchase.count({ where: { userId, offerId: offer.id, status: 'APPROVED' } });
    if (used >= offer.maxClaimsPerUser) throw new AppError('استخدمت هذا العرض بالحد الأقصى المسموح. سيُعيد Google Play المبلغ تلقائياً.', 409, 'OFFER_LIMIT_REACHED');
  }
}

async function resolveProduct(productId, { packageId = null, offerId = null } = {}) {
  if (offerId) {
    const offer = await prisma.offer.findUnique({ where: { id: String(offerId) } });
    if (!offer || offer.playProductId !== productId) throw new AppError('معرّف المنتج لا يطابق العرض.', 400, 'PRODUCT_MISMATCH');
    return offerProduct(offer);
  }
  const pkg = await prisma.pointPackage.findFirst({ where: packageId ? { id: String(packageId) } : { slug: productId } });
  if (pkg && pkg.slug === productId && pkg.isActive) {
    return { kind: 'package', pkg, offer: null, points: BigInt(pkg.points) + BigInt(pkg.bonusPoints) };
  }
  if (!packageId) {
    const offer = await prisma.offer.findFirst({ where: { playProductId: productId } });
    if (offer) return offerProduct(offer);
  }
  throw new AppError('معرّف المنتج لا يطابق باقة نشطة في المتجر.', 400, 'PRODUCT_MISMATCH');
}

async function offerProduct(offer) {
  if (!offer.packageId) throw new AppError('العرض غير مرتبط بباقة نقاط.', 400, 'OFFER_WITHOUT_PACKAGE');
  const pkg = await prisma.pointPackage.findUnique({ where: { id: offer.packageId } });
  if (!pkg) throw new AppError('الباقة المرتبطة بالعرض غير موجودة.', 400, 'OFFER_WITHOUT_PACKAGE');
  const points = offer.pointsOverride != null ? BigInt(offer.pointsOverride) : BigInt(pkg.points) + BigInt(pkg.bonusPoints);
  return { kind: 'offer', pkg, offer, points };
}

function checkAccount(userId, obfuscated) {
  // Only a TIKBOZ billing id (64 hex) is binding. v1.5–v1.7 app builds passed the package id / plan key here; those
  // purchases stay valid (the token itself is still single-use and bound to the first account that claims it).
  if (obfuscated && /^[0-9a-f]{64}$/.test(obfuscated) && obfuscated !== billingAccountId(userId)) {
    throw new AppError('عملية الشراء هذه تخص حساب TIKBOZ آخر.', 409, 'PURCHASE_ACCOUNT_MISMATCH');
  }
}

function inputs(productId, purchaseToken) {
  const p = String(productId || '').trim();
  const t = String(purchaseToken || '').trim();
  if (!p || !t || t.length > MAX_TOKEN || p.length > 150) throw new AppError('بيانات عملية الشراء ناقصة.', 400, 'PURCHASE_DATA_REQUIRED');
  return [p, t];
}

/** Consume (makes the product buyable again; implies acknowledgement). Falls back to acknowledge. Never throws. */
async function finishProduct(productId, purchaseToken) {
  try { await api.consumeProduct(productId, purchaseToken); return 'CONSUMED'; } catch (_) { /* fall back */ }
  try { await api.acknowledgeProduct(productId, purchaseToken); return 'ACKNOWLEDGED'; } catch (_) { return 'PENDING'; }
}

/**
 * Verifies a one-time purchase with Google and credits its points exactly once.
 * Returns { status: 'GRANTED'|'ALREADY_PROCESSED'|'PENDING', purchaseId?, pointsAdded? }.
 */
async function verifyProductPurchase({ userId, productId, purchaseToken, packageId = null, offerId = null }) {
  [productId, purchaseToken] = inputs(productId, purchaseToken);
  const hash = tokenHash(purchaseToken);
  const known = await prisma.purchase.findFirst({ where: { method: PROVIDER, reference: hash }, select: { id: true, userId: true, status: true, notes: true } });
  if (known) {
    if (known.userId !== userId) throw new AppError('تم استخدام عملية الشراء لحساب آخر.', 409, 'PURCHASE_ALREADY_CLAIMED');
    // restore after a crash: the points are there; make sure Google got the consume
    if (known.status === 'APPROVED' && !/"finish":"CONSUMED"/.test(known.notes || '')) {
      const receipt = await api.getProduct(productId, purchaseToken).catch(() => null);
      if (receipt && Number(receipt.consumptionState) === 0) await finishProduct(productId, purchaseToken);
    }
    return { status: 'ALREADY_PROCESSED', purchaseId: known.id, purchaseStatus: known.status };
  }
  const product = await resolveProduct(productId, { packageId, offerId });
  const receipt = await api.getProduct(productId, purchaseToken);
  if (!receipt) throw new AppError('لم يتعرف Google Play على عملية الشراء. لم تُضف النقاط.', 400, 'PURCHASE_NOT_VERIFIED');
  const state = Number(receipt.purchaseState);
  if (state === 2) return { status: 'PENDING' }; // e.g. cash payment not completed yet: nothing is credited
  if (state !== 0) throw new AppError('لم يؤكد Google Play أن عملية الشراء مكتملة. لم تُضف النقاط.', 400, 'PURCHASE_NOT_VERIFIED');
  if (receipt.productId && receipt.productId !== productId) throw new AppError('المنتج المؤكد من Google Play لا يطابق الباقة.', 400, 'PURCHASE_PRODUCT_MISMATCH');
  checkAccount(userId, receipt.obfuscatedExternalAccountId);

  const orderId = String(receipt.orderId || '').slice(0, 120) || null;
  const test = Number(receipt.purchaseType) === 0;
  let row;
  try {
    row = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${hash}))`;
      const raced = await tx.purchase.findFirst({ where: { method: PROVIDER, reference: hash } });
      if (raced) {
        if (raced.userId !== userId) throw new AppError('تم استخدام عملية الشراء لحساب آخر.', 409, 'PURCHASE_ALREADY_CLAIMED');
        return { ...raced, alreadyProcessed: true };
      }
      if (product.offer) {
        // one purchase of the same offer by the same user at a time, then the limit is counted again
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`offer:${product.offer.id}:${userId}`}))`;
        await assertOfferOnSale(tx, product.offer, userId);
      }
      const created = await tx.purchase.create({ data: {
        userId, packageId: product.pkg.id, offerId: product.offer ? product.offer.id : null, pointsGiven: product.points,
        priceCents: product.offer ? product.offer.newPriceCents : product.pkg.priceCents,
        currency: product.offer ? product.offer.currency : product.pkg.currency,
        method: PROVIDER, reference: hash, providerRef: `${PROVIDER}:${hash}`, status: 'APPROVED', approvedAt: new Date(),
        notes: JSON.stringify({ provider: 'Google Play', orderId, productId, kind: product.kind, test, offerTitle: product.offer ? product.offer.title : undefined }),
      } });
      await adjustPoints(userId, product.points, 'PURCHASE', {
        kind: 'PURCHASE', refType: 'Purchase', refId: created.id, idempotencyKey: `purchase:${created.id}`,
        note: `Google Play ${orderId || productId}${test ? ' (test)' : ''}`,
      }, tx);
      return created;
    });
  } catch (err) {
    if (err && err.code === 'P2002') {
      const raced = await prisma.purchase.findFirst({ where: { method: PROVIDER, reference: hash } });
      if (raced && raced.userId === userId) return { status: 'ALREADY_PROCESSED', purchaseId: raced.id, purchaseStatus: raced.status };
      throw new AppError('تم استخدام عملية الشراء لحساب آخر.', 409, 'PURCHASE_ALREADY_CLAIMED');
    }
    throw err;
  }
  if (row.alreadyProcessed) return { status: 'ALREADY_PROCESSED', purchaseId: row.id, purchaseStatus: row.status };
  const finish = Number(receipt.consumptionState) === 1 ? 'CONSUMED' : await finishProduct(productId, purchaseToken);
  await prisma.purchase.update({ where: { id: row.id }, data: { notes: JSON.stringify({ ...JSON.parse(row.notes), finish }) } }).catch(() => {});
  const { notify } = require('./notifications.service');
  await notify(userId, '💎 تمت إضافة النقاط', `تم التحقق من شرائك عبر Google Play وإضافة ${product.points.toString()} نقطة إلى رصيدك.`, 'success', { event: 'PURCHASE_APPROVED', purchaseId: row.id }).catch(() => {});
  return { status: 'GRANTED', purchaseId: row.id, pointsAdded: product.points.toString(), test };
}

/* ------------------------------------------------------------------ subscriptions (VIP) */

function planForProduct(settings, productId, planKey) {
  const plans = (settings.vipPro?.plans || []).filter((p) => p && p.enabled !== false);
  if (planKey) return plans.find((p) => p.key === planKey) || null;
  return plans.find((p) => vipPlanProducts(p).includes(productId)) || null;
}

/** What a VipSubscription row must say for this Google receipt. */
function subscriptionRow(receipt, item, now) {
  const state = String(receipt.subscriptionState || '');
  const expiry = item && item.expiryTime ? new Date(item.expiryTime) : null;
  const entitled = ENTITLED_STATES.includes(state) && expiry && expiry > now;
  let status = 'EXPIRED';
  if (entitled) status = 'ACTIVE';
  else if (HOLD_STATES.includes(state)) status = 'SUSPENDED';
  else if (state === 'SUBSCRIPTION_STATE_PENDING') status = 'PENDING';
  const end = expiry && !Number.isNaN(expiry.getTime()) ? (entitled || expiry <= now ? expiry : now) : now;
  return {
    status, entitled: Boolean(entitled),
    data: {
      storeState: state.slice(0, 60), expiresAt: end,
      autoRenewing: item && item.autoRenewingPlan ? item.autoRenewingPlan.autoRenewEnabled !== false : false,
      orderId: receipt.latestOrderId ? String(receipt.latestOrderId).slice(0, 120) : null,
      productId: item && item.productId ? String(item.productId).slice(0, 150) : null,
      lastSyncedAt: now,
    },
  };
}

/** A Play row cancelled by an admin, revoked, or replaced keeps that status: Google syncs only update store fields. */
function statusLocked(row) {
  return row.status === 'CANCELLED' || row.status === 'REJECTED' || (row.status === 'SUSPENDED' && row.remainingMs != null);
}

async function notifyUser(userId, title, body, data) {
  const { notify } = require('./notifications.service');
  await notify(userId, title, body, 'info', data).catch(() => {});
}

/**
 * Verifies a VIP subscription with Google and activates it (or re-syncs it: restore, renewal...).
 * Returns { status: 'ACTIVE'|'PENDING'|'INACTIVE'|..., subscriptionId, expiresAt, vipUntil }.
 */
async function verifySubscription({ userId, productId, purchaseToken, planKey = null, discountRewardId = null, restore = false }) {
  [productId, purchaseToken] = inputs(productId, purchaseToken);
  const settings = await getSettings();
  const plan = planForProduct(settings, productId, planKey);
  if (!plan) throw new AppError('معرّف منتج Google Play لا يطابق خطة VIP.', 400, 'VIP_PRODUCT_MISMATCH');
  let discount = null;
  if (discountRewardId) {
    discount = await prisma.wheelReward.findUnique({ where: { id: String(discountRewardId) } });
    if (!discount || discount.userId !== userId || discount.prizeType !== 'VIP_DISCOUNT') throw new AppError('الخصم غير موجود.', 404, 'DISCOUNT_NOT_FOUND');
    if (discount.vipPlanKey && discount.vipPlanKey !== plan.key) throw new AppError('هذا الخصم خاص بباقة VIP أخرى.', 400, 'DISCOUNT_WRONG_PLAN');
    const mapped = plan.discountProducts ? plan.discountProducts[String(discount.discountPct)] : null;
    if (!mapped) throw new AppError('هذا الخصم غير متاح عبر Google Play حالياً.', 400, 'DISCOUNT_NOT_ON_PLAY');
    if (mapped !== productId) throw new AppError('معرّف منتج Google Play لا يطابق الخصم.', 400, 'VIP_PRODUCT_MISMATCH');
  } else if (!vipPlanProducts(plan).includes(productId)) {
    throw new AppError('معرّف منتج Google Play لا يطابق خطة VIP.', 400, 'VIP_PRODUCT_MISMATCH');
  }
  const hash = tokenHash(purchaseToken);
  const known = await prisma.vipSubscription.findFirst({ where: { method: PROVIDER, reference: hash } });
  if (known && known.userId !== userId) throw new AppError('تم استخدام هذا الاشتراك لحساب آخر.', 409, 'VIP_PURCHASE_ALREADY_CLAIMED');

  const receipt = await api.getSubscription(purchaseToken);
  if (!receipt) throw new AppError('لم يتعرف Google Play على هذا الاشتراك.', 400, 'VIP_PURCHASE_NOT_VERIFIED');
  checkAccount(userId, receipt.externalAccountIdentifiers && receipt.externalAccountIdentifiers.obfuscatedExternalAccountId);
  const item = (Array.isArray(receipt.lineItems) ? receipt.lineItems : []).find((x) => x.productId === productId);
  if (!item) throw new AppError('المنتج المؤكد من Google Play لا يطابق خطة VIP.', 400, 'VIP_PRODUCT_MISMATCH');
  const now = new Date();
  const view = subscriptionRow(receipt, item, now);
  if (receipt.subscriptionState === 'SUBSCRIPTION_STATE_PENDING') return { status: 'PENDING' };
  if (!known && !view.entitled) {
    throw new AppError('اشتراك Google Play غير نشط أو منتهي. لم يتم تفعيل VIP.', 400, 'VIP_SUBSCRIPTION_INACTIVE');
  }
  const test = Boolean(receipt.testPurchase);
  const linkedHash = receipt.linkedPurchaseToken ? tokenHash(receipt.linkedPurchaseToken) : null;
  let sub = null;
  const user = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${hash}))`;
    return vip.relayoutInTx(tx, userId, { now, mutate: async () => {
      const existing = await tx.vipSubscription.findFirst({ where: { method: PROVIDER, reference: hash } });
      if (existing && existing.userId !== userId) throw new AppError('تم استخدام هذا الاشتراك لحساب آخر.', 409, 'VIP_PURCHASE_ALREADY_CLAIMED');
      if (existing) {
        sub = await tx.vipSubscription.update({ where: { id: existing.id }, data: { ...view.data, tokenEnc: existing.tokenEnc || sealToken(purchaseToken), ...(statusLocked(existing) ? {} : { status: view.status }) } });
      } else {
        sub = await tx.vipSubscription.create({ data: {
          userId, status: view.status, method: PROVIDER, reference: hash, kind: 'PLAY', source: 'PLAY', planKey: plan.key,
          priceCents: Math.max(0, Number(discount ? Math.round(Number(plan.priceCents || 0) * (100 - Number(discount.discountPct || 0)) / 100) : plan.priceCents || 0)),
          currency: String(plan.currency || settings.vipPro?.currency || 'USD').slice(0, 8),
          startsAt: receipt.startTime ? new Date(receipt.startTime) : now,
          durationDays: Number(plan.durationDays) || null,
          linkedTokenHash: linkedHash, tokenEnc: sealToken(purchaseToken),
          notes: JSON.stringify({ productId, test, discountRewardId: discount ? discount.id : undefined }),
          ...view.data,
        } });
        if (discount) {
          const used = await tx.wheelReward.updateMany({ where: { id: discount.id, status: 'ACTIVE' }, data: { status: 'USED', usedAt: now, usedRef: sub.id } });
          if (used.count !== 1) throw new AppError('هذا الخصم مستخدم أو منتهي الصلاحية.', 409, 'DISCOUNT_NOT_ACTIVE');
        }
      }
      if (linkedHash) {
        // upgrade / downgrade / re-subscribe: Google replaced the old token — the old period ends now
        await tx.vipSubscription.updateMany({
          where: { userId, method: PROVIDER, reference: linkedHash, status: { in: ['ACTIVE', 'SUSPENDED'] } },
          data: { status: 'CANCELLED', cancelledAt: now, expiresAt: now, storeState: 'REPLACED' },
        });
      }
    } });
  });
  if (receipt.acknowledgementState !== 'ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED' && view.entitled) {
    await api.acknowledgeSubscription(productId, purchaseToken).catch(() => null);
  }
  if (!known && view.entitled) {
    await notifyUser(userId, '👑 تم تفعيل VIP', `تم التحقق من اشتراك Google Play. VIP فعّال حتى ${new Date(view.data.expiresAt).toISOString().slice(0, 10)}.`, { event: 'VIP_PLAY_ACTIVATED' });
  }
  return {
    status: sub ? sub.status : view.status, storeState: view.data.storeState, subscriptionId: sub ? sub.id : null,
    expiresAt: view.data.expiresAt, autoRenewing: view.data.autoRenewing, vipUntil: user && user.vipProUntil, test, restored: Boolean(known) || restore,
  };
}

/** Re-reads a known subscription token from Google and applies it (RTDN, admin "sync"). */
async function syncSubscriptionToken(purchaseToken, { now = new Date() } = {}) {
  const hash = tokenHash(purchaseToken);
  const row = await prisma.vipSubscription.findFirst({ where: { method: PROVIDER, reference: hash } });
  if (!row) return { matched: false };
  const receipt = await api.getSubscription(purchaseToken);
  if (!receipt) return { matched: true, changed: false, reason: 'NOT_FOUND_ON_PLAY' };
  const productId = row.productId || (JSON.parse(row.notes || '{}').productId);
  const items = Array.isArray(receipt.lineItems) ? receipt.lineItems : [];
  const item = items.find((x) => x.productId === productId) || items[0];
  const view = subscriptionRow(receipt, item, now);
  const before = { status: row.status, expiresAt: row.expiresAt };
  let after = null;
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${hash}))`;
    await vip.relayoutInTx(tx, row.userId, { now, mutate: async () => {
      const cur = await tx.vipSubscription.findUnique({ where: { id: row.id } });
      after = await tx.vipSubscription.update({ where: { id: row.id }, data: { ...view.data, ...(statusLocked(cur) ? {} : { status: view.status }) } });
    } });
  });
  if (after.status === 'ACTIVE' && before.expiresAt && after.expiresAt > before.expiresAt && before.status === 'ACTIVE') {
    await notifyUser(row.userId, '👑 تم تجديد VIP', `تم تجديد اشتراك VIP عبر Google Play حتى ${after.expiresAt.toISOString().slice(0, 10)}.`, { event: 'VIP_PLAY_RENEWED' });
  } else if (before.status === 'ACTIVE' && after.status === 'SUSPENDED') {
    await notifyUser(row.userId, '⚠️ اشتراك VIP معلّق', 'تعذر تحصيل تجديد اشتراك VIP. حدّث طريقة الدفع في Google Play لاستعادته.', { event: 'VIP_PLAY_ON_HOLD' });
  } else if (before.status !== 'ACTIVE' && after.status === 'ACTIVE') {
    await notifyUser(row.userId, '👑 عاد VIP', 'تم استئناف اشتراك VIP عبر Google Play.', { event: 'VIP_PLAY_RECOVERED' });
  }
  return { matched: true, changed: before.status !== after.status || String(before.expiresAt) !== String(after.expiresAt), status: after.status, expiresAt: after.expiresAt, storeState: view.data.storeState };
}

/** Refund / chargeback / revocation of a subscription: VIP from that token ends now. */
async function revokeSubscriptionToken(purchaseToken, { now = new Date(), reason = 'VOIDED' } = {}) {
  const hash = tokenHash(purchaseToken);
  const row = await prisma.vipSubscription.findFirst({ where: { method: PROVIDER, reference: hash } });
  if (!row) return { matched: false };
  if (row.revokedAt) return { matched: true, alreadyProcessed: true };
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${hash}))`;
    await vip.relayoutInTx(tx, row.userId, { now, mutate: async () => {
      await tx.vipSubscription.update({ where: { id: row.id }, data: {
        status: 'CANCELLED', revokedAt: now, cancelledAt: now, storeState: String(reason).slice(0, 60),
        expiresAt: row.expiresAt && row.expiresAt > now ? now : row.expiresAt, autoRenewing: false,
      } });
    } });
  });
  await notifyUser(row.userId, '👑 تم إلغاء VIP', 'تم استرداد مبلغ اشتراك VIP عبر Google Play، لذلك أُلغي الاشتراك المرتبط به.', { event: 'VIP_PLAY_REVOKED' });
  return { matched: true, revoked: true };
}

/** Refund / chargeback of a points purchase: points are taken back (never below zero; shortfall recorded). */
async function refundProductToken(purchaseToken) {
  const hash = tokenHash(purchaseToken);
  const row = await prisma.purchase.findFirst({ where: { method: PROVIDER, reference: hash } });
  if (!row) return { matched: false };
  if (row.status !== 'APPROVED') return { matched: true, alreadyProcessed: true, status: row.status };
  const out = await payments.refund(row.id, { source: 'google_play_voided', reason: 'Google Play refund / chargeback' });
  await notifyUser(row.userId, '💎 استرداد عملية شراء', `تم استرداد مبلغ عملية شراء عبر Google Play، وخُصمت ${out.reversed} نقطة المرتبطة بها.`, { event: 'PURCHASE_REFUNDED', purchaseId: row.id });
  return { matched: true, refunded: true, ...out };
}

/* ------------------------------------------------------------------ scheduled sync (v1.9) */

const SWEEP_EVERY_MS = 30 * 60 * 1000;
let lastSweep = 0;
const VOIDED_KEY = 'google-play:voided-checkpoint';

/**
 * Runs from the scheduler (every 30 min at most): works even when Real-time developer notifications are not set up.
 *  1. subscriptions that end within 2 h, ended, or were not checked for 24 h are re-read from Google
 *     (renewal extends VIP, cancellation keeps it until the end, expiry / on-hold stops it);
 *  2. refunds and chargebacks (voided purchases) since the last run take the points back / revoke VIP, once.
 */
async function sweep(now = new Date(), { force = false } = {}) {
  if (!isConfigured()) return { skipped: 'NOT_CONFIGURED' };
  if (!force && Date.now() - lastSweep < SWEEP_EVERY_MS) return { skipped: 'RECENT' };
  lastSweep = Date.now();
  const out = { synced: 0, failed: 0, refunded: 0, revoked: 0 };
  const due = await prisma.vipSubscription.findMany({
    where: {
      method: PROVIDER, tokenEnc: { not: null }, status: { in: ['ACTIVE', 'SUSPENDED', 'PENDING'] },
      OR: [{ expiresAt: { lt: new Date(now.getTime() + 2 * 3600 * 1000) } }, { lastSyncedAt: null }, { lastSyncedAt: { lt: new Date(now.getTime() - 24 * 3600 * 1000) } }],
    },
    orderBy: { expiresAt: 'asc' }, take: 50, select: { id: true, tokenEnc: true },
  });
  for (const row of due) {
    const token = openToken(row.tokenEnc);
    if (!token) { out.failed += 1; continue; }
    try { await syncSubscriptionToken(token, { now }); out.synced += 1; } catch (_) { out.failed += 1; } // eslint-disable-line no-await-in-loop
  }
  // refunds / chargebacks: Google keeps 30 days of voided purchases; read from the last checkpoint (max 30 days)
  const cp = await prisma.appSetting.findUnique({ where: { key: VOIDED_KEY } }).catch(() => null);
  const since = Math.max(Number(cp && cp.valueJson && cp.valueJson.at) || 0, now.getTime() - 30 * 86400000);
  try {
    const voided = await api.listVoided(since - 60000);
    for (const v of voided) {
      if (!v || !v.purchaseToken) continue;
      const hash = tokenHash(v.purchaseToken);
      // eslint-disable-next-line no-await-in-loop
      if (await prisma.purchase.findFirst({ where: { method: PROVIDER, reference: hash }, select: { id: true } })) {
        const r = await refundProductToken(v.purchaseToken); // eslint-disable-line no-await-in-loop
        if (r.refunded) out.refunded += 1;
      } else {
        const r = await revokeSubscriptionToken(v.purchaseToken, { now }); // eslint-disable-line no-await-in-loop
        if (r.revoked) out.revoked += 1;
      }
    }
    await prisma.appSetting.upsert({ where: { key: VOIDED_KEY }, create: { key: VOIDED_KEY, valueJson: { at: now.getTime() } }, update: { valueJson: { at: now.getTime() } } });
  } catch (err) {
    out.voidedError = err.code || err.message;
  }
  return out;
}

/* ------------------------------------------------------------------ restore */

/**
 * "Restore purchases": the app sends every purchase Google Play still reports for the signed-in Play account.
 * Each one is verified exactly like a new purchase (idempotent): nothing is granted twice, unconsumed points are
 * credited, active subscriptions are re-linked to this TIKBOZ account (never to another one).
 */
async function restore(userId, purchases) {
  if (!Array.isArray(purchases)) throw new AppError('قائمة المشتريات مطلوبة.', 400, 'PURCHASES_REQUIRED');
  if (purchases.length > 50) throw new AppError('عدد كبير من المشتريات.', 400, 'TOO_MANY_PURCHASES');
  const settings = await getSettings();
  const results = [];
  for (const p of purchases) {
    const productId = String((p && p.productId) || '').trim();
    try {
      const isSub = p && p.type === 'subs' ? true : p && p.type === 'inapp' ? false : Boolean(planForProduct(settings, productId, null));
      const r = isSub
        ? await verifySubscription({ userId, productId, purchaseToken: p.purchaseToken, restore: true })
        : await verifyProductPurchase({ userId, productId, purchaseToken: p.purchaseToken });
      results.push({ productId, ok: true, type: isSub ? 'subs' : 'inapp', ...r });
    } catch (err) {
      results.push({ productId, ok: false, code: err.code || 'ERROR', message: err.message });
    }
  }
  return results;
}

/* ------------------------------------------------------------------ RTDN (Pub/Sub push) */

let jwksCache = null; // { keys, exp }
async function googleKeys() {
  if (jwksCache && jwksCache.exp > Date.now()) return jwksCache.keys;
  const res = await fetch('https://www.googleapis.com/oauth2/v3/certs', { signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw new AppError('تعذر جلب مفاتيح Google', 503, 'GOOGLE_CERTS_UNAVAILABLE');
  const data = await res.json();
  jwksCache = { keys: data.keys || [], exp: Date.now() + 3600000 };
  return jwksCache.keys;
}
let keysProvider = googleKeys;
/** Tests only: replaces the provider of Google's public keys (JWKS). */
function setKeysProvider(fn) { keysProvider = fn || googleKeys; jwksCache = null; }

/** Verifies the OIDC token Pub/Sub attaches to every push (RS256, issuer, audience, expiry, sender). */
async function verifyPushJwt(jwt) {
  const parts = String(jwt || '').split('.');
  if (parts.length !== 3) return false;
  let header; let claims;
  try { header = JSON.parse(Buffer.from(parts[0], 'base64url')); claims = JSON.parse(Buffer.from(parts[1], 'base64url')); } catch { return false; }
  if (header.alg !== 'RS256') return false;
  const jwk = (await keysProvider()).find((k) => k.kid === header.kid);
  if (!jwk) return false;
  const ok = crypto.verify('RSA-SHA256', Buffer.from(`${parts[0]}.${parts[1]}`), crypto.createPublicKey({ key: jwk, format: 'jwk' }), Buffer.from(parts[2], 'base64url'));
  if (!ok) return false;
  const now = Math.floor(Date.now() / 1000);
  if (!['https://accounts.google.com', 'accounts.google.com'].includes(claims.iss)) return false;
  if (!claims.exp || claims.exp < now - 60) return false;
  if (claims.aud !== env.GOOGLE_PLAY_RTDN_AUDIENCE) return false;
  if (env.GOOGLE_PLAY_RTDN_SERVICE_ACCOUNT && (claims.email !== env.GOOGLE_PLAY_RTDN_SERVICE_ACCOUNT || claims.email_verified !== true)) return false;
  return true;
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a || '')); const y = Buffer.from(String(b || ''));
  return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y);
}

/** Is this push really from our Pub/Sub subscription? OIDC token (preferred) or the shared ?token= secret. */
async function authenticatePush(req) {
  if (!env.GOOGLE_PLAY_RTDN_AUDIENCE && !env.GOOGLE_PLAY_RTDN_TOKEN) {
    throw new AppError('إشعارات Google Play غير مُعدّة على الخادم.', 503, 'RTDN_NOT_CONFIGURED');
  }
  const auth = String(req.headers.authorization || '');
  if (env.GOOGLE_PLAY_RTDN_AUDIENCE && auth.startsWith('Bearer ') && await verifyPushJwt(auth.slice(7))) return true;
  if (env.GOOGLE_PLAY_RTDN_TOKEN && safeEqual(req.query && req.query.token, env.GOOGLE_PLAY_RTDN_TOKEN)) return true;
  throw new AppError('غير مصرّح', 401, 'RTDN_UNAUTHORIZED');
}

const SUB_TYPES = { 1: 'RECOVERED', 2: 'RENEWED', 3: 'CANCELED', 4: 'PURCHASED', 5: 'ON_HOLD', 6: 'IN_GRACE_PERIOD', 7: 'RESTARTED', 8: 'PRICE_CHANGE_CONFIRMED', 9: 'DEFERRED', 10: 'PAUSED', 11: 'PAUSE_SCHEDULE_CHANGED', 12: 'REVOKED', 13: 'EXPIRED', 19: 'PRICE_CHANGE_UPDATED', 20: 'PENDING_PURCHASE_CANCELED' };

/**
 * Handles one Pub/Sub push. Returns { status, ... } — PROCESSED / IGNORED / REJECTED. Throws on transient errors
 * so Pub/Sub retries (a retried message that was already processed is not processed again).
 */
async function handleRtdn(req) {
  await authenticatePush(req);
  const message = req.body && req.body.message;
  if (!message || !message.data) throw new AppError('رسالة غير صالحة', 400, 'RTDN_BAD_MESSAGE');
  const raw = Buffer.from(String(message.data), 'base64').toString('utf8');
  let n;
  try { n = JSON.parse(raw); } catch { throw new AppError('رسالة غير صالحة', 400, 'RTDN_BAD_MESSAGE'); }
  const messageId = String(message.messageId || message.message_id || sha256(raw));
  const type = n.subscriptionNotification ? `SUB_${SUB_TYPES[n.subscriptionNotification.notificationType] || n.subscriptionNotification.notificationType}`
    : n.voidedPurchaseNotification ? 'VOIDED'
    : n.oneTimeProductNotification ? `ONE_TIME_${n.oneTimeProductNotification.notificationType}`
    : n.testNotification ? 'TEST' : 'UNKNOWN';
  const { event, duplicate } = await payments.recordEvent(PROVIDER, messageId, type, raw);
  if (duplicate && ['PROCESSED', 'IGNORED', 'REJECTED'].includes(event.status)) return { status: event.status, duplicate: true };
  const done = async (status, error = null, purchaseId = null) => { await payments.finishEvent(event.id, status, { error, purchaseId }); return { status, type, error }; };

  if (n.packageName && n.packageName !== env.GOOGLE_PLAY_PACKAGE_NAME) return done('REJECTED', 'PACKAGE_MISMATCH');
  try {
    if (n.testNotification) return done('IGNORED', 'TEST_NOTIFICATION');
    if (n.subscriptionNotification) {
      const r = await syncSubscriptionToken(n.subscriptionNotification.purchaseToken);
      return done(r.matched ? 'PROCESSED' : 'IGNORED', r.matched ? null : 'UNKNOWN_TOKEN (the app links it on verify / restore)');
    }
    if (n.voidedPurchaseNotification) {
      const v = n.voidedPurchaseNotification;
      // never trust the body: the voided purchases list of Google must contain this token
      const since = Math.max(0, Number(n.eventTimeMillis || Date.now()) - 7 * 86400000);
      const list = await api.listVoided(since);
      if (!list.some((x) => x.purchaseToken === v.purchaseToken)) return done('REJECTED', 'NOT_IN_VOIDED_LIST');
      const r = Number(v.productType) === 1 ? await revokeSubscriptionToken(v.purchaseToken) : await refundProductToken(v.purchaseToken);
      return done(r.matched ? 'PROCESSED' : 'IGNORED', r.matched ? null : 'UNKNOWN_TOKEN');
    }
    if (n.oneTimeProductNotification) return done('IGNORED', 'CREDITED_ON_VERIFY');
    return done('IGNORED', 'UNKNOWN_TYPE');
  } catch (err) {
    await payments.finishEvent(event.id, 'FAILED', { error: err.message }).catch(() => {});
    throw err;
  }
}

module.exports = {
  parseServiceAccount, permissionCheck,
  PROVIDER, ENTITLED_STATES, tokenHash, billingAccountId, setApiClient, setKeysProvider, isConfigured, catalog,
  verifyProductPurchase, verifySubscription, syncSubscriptionToken, revokeSubscriptionToken, refundProductToken,
  restore, handleRtdn, verifyPushJwt, subscriptionRow,
  playProducts, resetAvailability, sweep, sealToken, openToken, assertOfferOnSale,
};
