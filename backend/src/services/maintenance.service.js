/**
 * Maintenance mode + app update policy (TIKBOZ v1.6).
 *
 * The server ENFORCES maintenance (the app screen is only the friendly face of it):
 *   - FULL: every /api call answers 503 {code:'MAINTENANCE'} except the always-open endpoints below;
 *   - PARTIAL: only the selected features answer 503;
 *   - staff accounts (when allowAdmins) and the exempt test accounts keep working;
 *   - /api/admin*, /health and the public state endpoints are never blocked (the admins must be able to switch
 *     it off; the app must be able to re-check).
 */
const prisma = require('../config/db');
const jwt = require('jsonwebtoken');
const env = require('../config/env');
const { readAccessToken } = require('../utils/authCookies');
const { getSettings } = require('./appSettings.service');
const V16 = require('./settingsV16');

const ALWAYS_OPEN = [
  /^\/api\/admin(?:-panel)?(?:\/|$)/,
  /^\/api\/app\/state(?:\/|$)/,
  /^\/api\/config\/client(?:\/|$)/,
  /^\/api\/auth\/(?:login|refresh|logout|me)(?:\/|$)/,
  /^\/health(?:\/|$)/,
  /^\/api\/odds(?:\/|$)/, // v1.10: the published odds stay readable
  /^\/api\/payments\/[^/]+\/webhook(?:\/|$)/, // provider notifications must never be lost
];

// feature -> request paths it covers (PARTIAL mode)
const FEATURE_PATHS = {
  signup: [/^\/api\/auth\/(?:register|signup|verify-email|resend-verification)/],
  tasks: [/^\/api\/tasks/],
  campaigns: [/^\/api\/campaigns/],
  purchases: [/^\/api\/packages\/[^/]+\/(?:buy|purchase)/, /^\/api\/packages\/(?:buy|purchase|google-play|paypal)/, /^\/api\/billing\/google-play\/(?:verify|restore)/, /^\/api\/offers\/[^/]+\/buy/, /^\/api\/vip\/(?:subscribe|google-play)/],
  wheel: [/^\/api\/wheel/, /^\/api\/referral-wheel\/spin/],
  rewards: [/^\/api\/rewards/],
  referrals: [/^\/api\/referrals/, /^\/api\/referral-wheel/],
  vip: [/^\/api\/vip/],
  offers: [/^\/api\/offers/],
};

let cache = { at: 0, settings: null };
const CACHE_MS = 5000;

async function cachedSettings(now = Date.now()) {
  if (!cache.settings || now - cache.at > CACHE_MS) cache = { at: now, settings: await getSettings() };
  return cache.settings;
}
function invalidate() { cache = { at: 0, settings: null }; }

function pathBlocked(m, path) {
  if (m.mode === 'FULL') return true;
  return (m.features || []).some((f) => (FEATURE_PATHS[f] || []).some((re) => re.test(path)));
}

/** Is the caller exempt (staff when allowed, or a listed test account)? */
async function callerExempt(req, m) {
  const token = readAccessToken(req);
  if (!token) return false;
  let payload;
  try { payload = jwt.verify(token, env.JWT_ACCESS_SECRET); } catch (_) { return false; }
  const id = payload && payload.sub;
  if (!id) return false;
  const user = await prisma.user.findUnique({ where: { id }, select: { role: true, email: true, status: true, sessionVersion: true, deletedAt: true } });
  if (!user || user.deletedAt || (payload.tv ?? 0) !== (user.sessionVersion ?? 0)) return false;
  if ((m.exemptUserIds || []).includes(id)) return true;
  if (m.allowAdmins && user.role !== 'USER' && user.status === 'ACTIVE') return true;
  return (m.exemptEmails || []).includes(String(user.email || '').toLowerCase());
}

/** Public, localised-ready state the app shows (no exemption lists, no internal data). */
function publicMaintenance(m, now = Date.now()) {
  const active = V16.maintenanceActive(m, now);
  return {
    active,
    mode: m.mode,
    features: m.mode === 'PARTIAL' ? m.features : [],
    startsAt: m.startsAt,
    endsAt: m.endsAt,
    showCountdown: m.showCountdown,
    secondsLeft: m.endsAt ? Math.max(0, Math.floor((new Date(m.endsAt).getTime() - now) / 1000)) : null,
    titleAr: m.titleAr, titleEn: m.titleEn, titleFr: m.titleFr,
    messageAr: m.messageAr, messageEn: m.messageEn, messageFr: m.messageFr,
    reasonAr: m.reasonAr, reasonEn: m.reasonEn, reasonFr: m.reasonFr,
    buttons: m.buttons,
    serverNow: new Date(now).toISOString(),
  };
}

/** Express middleware, mounted before the API routes. */
function gate() {
  return async (req, res, next) => {
    try {
      const path = req.originalUrl.split('?')[0];
      if (!path.startsWith('/api') || ALWAYS_OPEN.some((re) => re.test(path))) return next();
      const settings = await cachedSettings();
      const m = settings.app.maintenance;
      if (!V16.maintenanceActive(m) || !pathBlocked(m, path)) return next();
      if (await callerExempt(req, m)) return next();
      return res.status(503).json({ success: false, code: 'MAINTENANCE', message: m.messageAr || 'التطبيق تحت الصيانة', maintenance: publicMaintenance(m) });
    } catch (err) {
      // never take the API down because the maintenance check itself failed
      console.warn('[maintenance] gate check failed:', err.message);
      return next();
    }
  };
}

/** State for the app: maintenance + update decision for its build + official links. */
async function appState({ build, req } = {}) {
  const settings = await getSettings();
  const m = settings.app.maintenance;
  const pm = publicMaintenance(m);
  if (pm.active && req && await callerExempt(req, m)) { pm.active = false; pm.exempt = true; }
  const u = settings.updates;
  const decision = V16.updateDecision(u, build);
  return {
    maintenance: pm,
    update: {
      ...decision,
      latestVersion: u.latestVersion, latestBuild: u.latestBuild, minSupportedBuild: u.minSupportedBuild,
      allowLater: decision.required ? false : u.allowLater,
      playUrl: u.playUrl, downloadUrl: u.downloadUrl,
      titleAr: u.titleAr, titleEn: u.titleEn, titleFr: u.titleFr,
      messageAr: u.messageAr, messageEn: u.messageEn, messageFr: u.messageFr,
      notesAr: u.notesAr, notesEn: u.notesEn, notesFr: u.notesFr,
    },
    links: {
      privacyUrl: settings.app.privacyUrl,
      termsUrl: settings.app.termsUrl,
      website: V16.OFFICIAL_SITE_URL,
      supportEmail: settings.app.supportEmail,
    },
  };
}

module.exports = { gate, appState, publicMaintenance, pathBlocked, callerExempt, invalidate, FEATURE_PATHS, ALWAYS_OPEN };
