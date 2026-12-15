/**
 * TIKBOZ v1.6 settings sections (stored in the same AppSetting "system_config" JSON, editable from the admin
 * panel, applied by the server and the app WITHOUT a new APK):
 *   app.privacyUrl / app.termsUrl   official legal pages (old TikBoost links are replaced automatically)
 *   app.maintenance                 maintenance mode (full or targeted), window, texts, buttons, exemptions
 *   updates                         latest / minimum version, optional or forced update, links, notes
 *   taskBonus                       the "+5" task reward rule (value, tasks, audience, limits, cool-down, VIP)
 *   vipPro.rewards                  VIP daily / login / renewal rewards and per-type multipliers
 *   referralProgram                 per-qualified reward, milestones, admin adjustments policy
 */

const OFFICIAL_PRIVACY_URL = 'https://whsto.com/tikboz/privacy/';
const OFFICIAL_TERMS_URL = 'https://whsto.com/tikboz/terms/';
const OFFICIAL_SITE_URL = 'https://whsto.com';
// the Google Play listing (package registered in Play Console; the website APK keeps com.tikboost.wh.app)
const PLAY_URL = 'https://play.google.com/store/apps/details?id=com.whsto.tikboz';
const CAMPAIGN_TYPES = ['FOLLOWERS', 'LIKES', 'VIEWS', 'COMMENTS'];
const MAINTENANCE_FEATURES = ['signup', 'tasks', 'campaigns', 'purchases', 'wheel', 'rewards', 'referrals', 'vip', 'offers'];
// Download links the app may open. Anything else is refused when saved (no update from unknown sources).
const DEFAULT_UPDATE_HOSTS = ['play.google.com', 'whsto.com', 'www.whsto.com'];

const str = (v, fb = '', max = 2000) => {
  if (v === undefined || v === null) return fb;
  return String(v).trim().slice(0, max);
};
const bool = (v, fb) => {
  if (typeof v === 'boolean') return v;
  if (v === 'true' || v === 1 || v === '1') return true;
  if (v === 'false' || v === 0 || v === '0') return false;
  return fb;
};
const int = (v, min, max, fb) => {
  const n = Number.parseInt(v, 10);
  if (!Number.isFinite(n)) return fb;
  return Math.min(max, Math.max(min, n));
};
const num = (v, min, max, fb) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return fb;
  return Math.min(max, Math.max(min, n));
};
const isoOrNull = (v) => {
  if (!v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

/** https URL with a host, or null. Rejects javascript:, data:, credentials, spaces. */
function httpsUrl(value) {
  const s = str(value, '', 2000);
  if (!s) return null;
  let u;
  try { u = new URL(s); } catch (_) { return null; }
  if (u.protocol !== 'https:' || !u.hostname || u.username || u.password) return null;
  return u.toString();
}

/**
 * Legal links: an https URL the admin saved is kept. Empty, invalid, non-https, old TikBoost / tikboost.*
 * links and the previous upper-case default are replaced by the official TIKBOZ pages.
 */
function legalUrl(value, official) {
  const u = httpsUrl(value);
  if (!u) return official;
  const lower = u.toLowerCase();
  if (lower.includes('tikboost')) return official;
  if (lower === official.toLowerCase()) return official;
  return u;
}

/** AR/EN/FR texts. Titles and messages fall back to the defaults when left empty; reasons/notes may be empty. */
function textSet(src, base, fb = {}) {
  const o = src || {};
  const pick = (v, d) => {
    const s = str(v, d || '', 1000);
    return s === '' && d ? d : s;
  };
  return {
    [`${base}Ar`]: pick(o[`${base}Ar`] ?? o[base], fb.ar),
    [`${base}En`]: pick(o[`${base}En`], fb.en),
    [`${base}Fr`]: pick(o[`${base}Fr`], fb.fr),
  };
}

function button(src, fb) {
  const b = src || {};
  const url = b.url === undefined ? fb.url : (b.url === '' ? '' : (httpsUrl(b.url) || fb.url));
  return {
    show: bool(b.show, fb.show),
    labelAr: str(b.labelAr, fb.labelAr, 60),
    labelEn: str(b.labelEn, fb.labelEn, 60),
    labelFr: str(b.labelFr, fb.labelFr, 60),
    url: url || '',
  };
}

const DEFAULT_MAINTENANCE = {
  enabled: false,
  mode: 'FULL',            // FULL = the whole app; PARTIAL = only `features`
  features: [],
  startsAt: null,          // optional window (ISO). Enabled + no window = active now until switched off
  endsAt: null,            // expected return, drives the countdown
  showCountdown: true,
  autoEnd: false,          // true = maintenance switches itself off at endsAt
  allowAdmins: true,       // staff accounts keep using the app
  exemptEmails: [],        // test accounts that bypass maintenance
  exemptUserIds: [],
  titleAr: 'التطبيق تحت الصيانة', titleEn: 'Under maintenance', titleFr: 'Maintenance en cours',
  messageAr: 'نعمل على تحسين TIKBOZ. سنعود قريباً، شكراً لصبرك.', messageEn: 'We are improving TIKBOZ. We will be back soon, thank you for your patience.', messageFr: 'Nous améliorons TIKBOZ. Nous revenons bientôt, merci de votre patience.',
  reasonAr: '', reasonEn: '', reasonFr: '',
  buttons: {
    retry: { show: true, labelAr: 'إعادة المحاولة', labelEn: 'Try again', labelFr: 'Réessayer', url: '' },
    update: { show: false, labelAr: 'تحميل التحديث', labelEn: 'Download update', labelFr: 'Télécharger la mise à jour', url: PLAY_URL },
    website: { show: true, labelAr: 'الموقع الرسمي', labelEn: 'Official website', labelFr: 'Site officiel', url: OFFICIAL_SITE_URL },
    support: { show: true, labelAr: 'تواصل مع الدعم', labelEn: 'Contact support', labelFr: 'Contacter le support', url: `${OFFICIAL_SITE_URL}/contact/` },
  },
  // legacy field read by app versions <= 1.5 (kept equal to messageAr automatically; messageEn/messageFr are shared)
  message: '',
};

function normalizeMaintenance(m) {
  const src = m || {};
  const d = DEFAULT_MAINTENANCE;
  const out = {
    enabled: bool(src.enabled, false),
    mode: src.mode === 'PARTIAL' ? 'PARTIAL' : 'FULL',
    features: Array.isArray(src.features) ? [...new Set(src.features.map(String).filter((f) => MAINTENANCE_FEATURES.includes(f)))] : [],
    startsAt: isoOrNull(src.startsAt),
    endsAt: isoOrNull(src.endsAt),
    showCountdown: bool(src.showCountdown, d.showCountdown),
    autoEnd: bool(src.autoEnd, d.autoEnd),
    allowAdmins: bool(src.allowAdmins, d.allowAdmins),
    exemptEmails: Array.isArray(src.exemptEmails) ? [...new Set(src.exemptEmails.map((e) => str(e, '', 254).toLowerCase()).filter((e) => e.includes('@')))].slice(0, 50) : [],
    exemptUserIds: Array.isArray(src.exemptUserIds) ? [...new Set(src.exemptUserIds.map((e) => str(e, '', 64)).filter(Boolean))].slice(0, 50) : [],
    // a v1.5 admin "message" becomes the Arabic message when no v1.6 text exists yet
    ...textSet({ ...src, messageAr: src.messageAr ?? (src.message || undefined) }, 'message', { ar: d.messageAr, en: d.messageEn, fr: d.messageFr }),
    ...textSet(src, 'title', { ar: d.titleAr, en: d.titleEn, fr: d.titleFr }),
    ...textSet(src, 'reason'),
    buttons: {
      retry: button(src.buttons && src.buttons.retry, d.buttons.retry),
      update: button(src.buttons && src.buttons.update, d.buttons.update),
      website: button(src.buttons && src.buttons.website, d.buttons.website),
      support: button(src.buttons && src.buttons.support, d.buttons.support),
    },
  };
  if (out.mode === 'PARTIAL' && !out.features.length) out.mode = 'FULL';
  out.message = out.messageAr; // legacy readers
  return out;
}

/** Is maintenance in force at `now`? (enabled AND inside the optional window) */
function maintenanceActive(m, now = Date.now()) {
  if (!m || !m.enabled) return false;
  if (m.startsAt && new Date(m.startsAt).getTime() > now) return false;
  // endsAt is the EXPECTED return (countdown). It only ends maintenance by itself when autoEnd is on.
  if (m.autoEnd && m.endsAt && new Date(m.endsAt).getTime() <= now) return false;
  return true;
}

const DEFAULT_UPDATES = {
  latestVersion: '1.6.0',
  latestBuild: 13,
  minSupportedBuild: 0,     // builds below this MUST update (forced)
  forceUpdate: false,       // force every build below latestBuild
  allowLater: true,         // optional update: show "Later"
  playUrl: PLAY_URL,
  downloadUrl: '',
  allowedHosts: DEFAULT_UPDATE_HOSTS,
  titleAr: 'تحديث جديد متاح', titleEn: 'A new update is available', titleFr: 'Une nouvelle mise à jour est disponible',
  messageAr: 'حدّث TIKBOZ للحصول على أحدث المزايا والإصلاحات.', messageEn: 'Update TIKBOZ to get the latest features and fixes.', messageFr: 'Mettez à jour TIKBOZ pour profiter des dernières nouveautés.',
  notesAr: '', notesEn: '', notesFr: '',
};

function hostAllowed(url, hosts) {
  try { return hosts.includes(new URL(url).hostname.toLowerCase()); } catch (_) { return false; }
}

function normalizeUpdates(u) {
  const src = u || {};
  const d = DEFAULT_UPDATES;
  const hosts = Array.isArray(src.allowedHosts) && src.allowedHosts.length
    ? [...new Set(src.allowedHosts.map((h) => str(h, '', 120).toLowerCase()).filter((h) => /^[a-z0-9.-]+\.[a-z]{2,}$/.test(h)))].slice(0, 10)
    : d.allowedHosts.slice();
  const link = (v, fb) => {
    if (v === '') return '';
    const x = httpsUrl(v);
    return x && hostAllowed(x, hosts) ? x : fb;
  };
  const latestBuild = int(src.latestBuild, 1, 1000000, d.latestBuild);
  return {
    latestVersion: str(src.latestVersion, d.latestVersion, 20).replace(/[^0-9A-Za-z.+-]/g, '') || d.latestVersion,
    latestBuild,
    minSupportedBuild: int(src.minSupportedBuild, 0, latestBuild, d.minSupportedBuild),
    forceUpdate: bool(src.forceUpdate, d.forceUpdate),
    allowLater: bool(src.allowLater, d.allowLater),
    playUrl: link(src.playUrl, d.playUrl),
    downloadUrl: link(src.downloadUrl, d.downloadUrl),
    allowedHosts: hosts,
    ...textSet(src, 'title', { ar: d.titleAr, en: d.titleEn, fr: d.titleFr }),
    ...textSet(src, 'message', { ar: d.messageAr, en: d.messageEn, fr: d.messageFr }),
    ...textSet(src, 'notes'),
  };
}

/** What the app with build `build` must do. */
function updateDecision(updates, build) {
  const b = Number.parseInt(build, 10);
  if (!Number.isFinite(b) || b <= 0) return { available: false, required: false };
  const available = b < updates.latestBuild;
  const required = available && (b < updates.minSupportedBuild || updates.forceUpdate);
  return { available, required };
}

const DEFAULT_TASK_BONUS = {
  enabled: true,
  points: 5,                    // the "+5": extra points per eligible task (regular executors)
  vipPoints: 5,                 // extra points for VIP executors (when not using their plan value)
  usePlanBonusForVip: true,     // VIP executors get their plan's "bonusPerTask" (the perk shown in the shop)
  appliesTo: 'VIP_CAMPAIGNS',   // VIP_CAMPAIGNS (campaigns created by VIP members) | ALL_CAMPAIGNS
  campaignTypes: CAMPAIGN_TYPES.slice(),
  audience: 'ALL',              // ALL | VIP_ONLY | REGULAR_ONLY
  maxPerDay: 0,                 // 0 = unlimited
  maxPerWeek: 0,
  maxTotal: 0,
  cooldownSeconds: 0,
  vipMultipliers: { FOLLOWERS: 1, LIKES: 1, VIEWS: 1, COMMENTS: 1 }, // VIP base-reward multiplier per task type
};

function normalizeTaskBonus(t, legacyBonusPerTask) {
  const src = t || {};
  const d = DEFAULT_TASK_BONUS;
  const fallbackPoints = legacyBonusPerTask === undefined ? d.points : int(legacyBonusPerTask, 0, 100000, d.points);
  const mult = src.vipMultipliers || {};
  return {
    enabled: bool(src.enabled, d.enabled),
    points: int(src.points, 0, 100000, fallbackPoints),
    vipPoints: int(src.vipPoints, 0, 100000, int(src.points, 0, 100000, fallbackPoints)),
    usePlanBonusForVip: bool(src.usePlanBonusForVip, d.usePlanBonusForVip),
    appliesTo: src.appliesTo === 'ALL_CAMPAIGNS' ? 'ALL_CAMPAIGNS' : 'VIP_CAMPAIGNS',
    campaignTypes: Array.isArray(src.campaignTypes) ? CAMPAIGN_TYPES.filter((x) => src.campaignTypes.includes(x)) : d.campaignTypes.slice(),
    audience: ['ALL', 'VIP_ONLY', 'REGULAR_ONLY'].includes(src.audience) ? src.audience : d.audience,
    maxPerDay: int(src.maxPerDay, 0, 100000, d.maxPerDay),
    maxPerWeek: int(src.maxPerWeek, 0, 1000000, d.maxPerWeek),
    maxTotal: int(src.maxTotal, 0, 100000000, d.maxTotal),
    cooldownSeconds: int(src.cooldownSeconds, 0, 7 * 86400, d.cooldownSeconds),
    vipMultipliers: Object.fromEntries(CAMPAIGN_TYPES.map((k) => [k, num(mult[k], 1, 10, 1)])),
  };
}

const DEFAULT_VIP_REWARDS = { dailyPoints: 0, loginPoints: 0, renewalPoints: 0, grantGiftPoints: 0 };

function normalizeVipRewards(r) {
  const src = r || {};
  return {
    dailyPoints: int(src.dailyPoints, 0, 1000000, 0),
    loginPoints: int(src.loginPoints, 0, 1000000, 0),
    renewalPoints: int(src.renewalPoints, 0, 1000000, 0),
    grantGiftPoints: int(src.grantGiftPoints, 0, 1000000, 0),
  };
}

/** Extra presentation/offer fields of a VIP plan (the v1.5 fields are normalised by appSettings). */
function normalizeVipPlanExtras(plan) {
  const p = plan || {};
  const perks = Array.isArray(p.perks) ? p.perks.map((x) => str(x, '', 120)).filter(Boolean).slice(0, 12) : [];
  return {
    period: ['WEEKLY', 'MONTHLY', 'QUARTERLY', 'YEARLY', 'CUSTOM'].includes(p.period) ? p.period : (Number(p.durationDays) >= 360 ? 'YEARLY' : Number(p.durationDays) >= 85 ? 'QUARTERLY' : Number(p.durationDays) >= 28 ? 'MONTHLY' : Number(p.durationDays) >= 7 ? 'WEEKLY' : 'CUSTOM'),
    perks,
    icon: str(p.icon, '👑', 8),
    color: /^#[0-9a-fA-F]{6}$/.test(String(p.color || '')) ? p.color : '#F5B300',
    badge: str(p.badge, '', 30),
    discountPct: int(p.discountPct, 0, 90, 0),
    offerEndsAt: isoOrNull(p.offerEndsAt),
    description: str(p.description, '', 300),
    // v1.7: Google Play product to sell this plan with a wheel discount, per discount % (created in Play Console)
    discountProducts: (() => {
      const src = p.discountProducts && typeof p.discountProducts === 'object' ? p.discountProducts : {};
      const out = {};
      Object.keys(src).slice(0, 20).forEach((k) => {
        const pct = Number(k);
        const id = String(src[k] || '').trim();
        if (Number.isInteger(pct) && pct >= 1 && pct <= 90 && /^[a-z0-9][a-z0-9._]{0,99}$/.test(id)) out[String(pct)] = id;
      });
      return out;
    })(),
  };
}

const DEFAULT_REFERRAL_PROGRAM = {
  perQualifiedEnabled: true,         // the existing per-referral bonus (rewards.referralBonusPoints)
  milestonesEnabled: false,
  milestones: [{ count: 5, points: 500 }, { count: 10, points: 1500 }, { count: 50, points: 10000 }],
  adminAdjustmentsCountForRewards: false, // default for the checkbox shown on every admin adjustment
};

function normalizeReferralProgram(r) {
  const src = r || {};
  const d = DEFAULT_REFERRAL_PROGRAM;
  const ms = Array.isArray(src.milestones) ? src.milestones : d.milestones;
  const seen = new Set();
  const milestones = ms
    .map((m) => ({ count: int(m && m.count, 1, 1000000, 0), points: int(m && m.points, 0, 100000000, 0) }))
    .filter((m) => m.count > 0 && !seen.has(m.count) && seen.add(m.count))
    .sort((a, b) => a.count - b.count)
    .slice(0, 20);
  return {
    perQualifiedEnabled: bool(src.perQualifiedEnabled, d.perQualifiedEnabled),
    milestonesEnabled: bool(src.milestonesEnabled, d.milestonesEnabled),
    milestones,
    adminAdjustmentsCountForRewards: bool(src.adminAdjustmentsCountForRewards, d.adminAdjustmentsCountForRewards),
  };
}

module.exports = {
  OFFICIAL_PRIVACY_URL,
  OFFICIAL_TERMS_URL,
  OFFICIAL_SITE_URL,
  PLAY_URL,
  CAMPAIGN_TYPES,
  MAINTENANCE_FEATURES,
  DEFAULT_MAINTENANCE,
  DEFAULT_UPDATES,
  DEFAULT_TASK_BONUS,
  DEFAULT_VIP_REWARDS,
  DEFAULT_REFERRAL_PROGRAM,
  httpsUrl,
  legalUrl,
  hostAllowed,
  normalizeMaintenance,
  maintenanceActive,
  normalizeUpdates,
  updateDecision,
  normalizeTaskBonus,
  normalizeVipRewards,
  normalizeVipPlanExtras,
  normalizeReferralProgram,
};
