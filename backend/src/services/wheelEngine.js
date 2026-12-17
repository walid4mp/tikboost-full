/**
 * Pure (database-free) helpers for both wheels: weighted prize selection, chance
 * percentages, invite accounting and the referral-wheel schedule engine.
 * Everything here is deterministic given its inputs (except pickWeighted, which uses
 * crypto.randomInt) so it can be unit-tested without Prisma.
 */
const crypto = require('crypto');

/* ------------------------------------------------------------------ prizes */

function positiveWeight(prize) {
  const w = Number(prize && prize.weight);
  return Number.isFinite(w) && w > 0 ? Math.floor(w) : 0;
}

/** Chance (%) of every prize, rounded to 2 decimals. Prizes with weight 0 get 0. */
function chancePcts(prizes) {
  const total = prizes.reduce((s, p) => s + positiveWeight(p), 0);
  return prizes.map((p) => (total > 0 ? Math.round((positiveWeight(p) / total) * 10000) / 100 : 0));
}

/**
 * Server-side weighted random choice using a CSPRNG. `randomInt` is injectable for tests.
 * Returns null when no prize has a positive weight.
 */
function pickWeighted(prizes, randomInt = crypto.randomInt) {
  const total = prizes.reduce((s, p) => s + positiveWeight(p), 0);
  if (total <= 0) return null;
  let r = randomInt(0, total); // [0, total)
  for (const p of prizes) {
    const w = positiveWeight(p);
    if (w === 0) continue;
    if (r < w) return p;
    r -= w;
  }
  return null; // unreachable
}

/* ------------------------------------------------------------------ invites */

/** available = qualified - consumed, never negative. */
function inviteAccounting({ qualified, consumed, required }) {
  const q = Math.max(0, Number(qualified) || 0);
  const c = Math.max(0, Number(consumed) || 0);
  const req = Math.max(1, Number(required) || 1);
  const available = Math.max(0, q - c);
  return {
    totalInvites: q,
    consumedInvites: c,
    availableInvites: available,
    requiredInvites: req,
    canSpin: available >= req,
    progressPct: Math.min(100, Math.floor((Math.min(available, req) / req) * 100)),
  };
}

/* ------------------------------------------------------------------ time zones */

const dtfCache = new Map();
function dtf(tz) {
  let f = dtfCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    dtfCache.set(tz, f);
  }
  return f;
}

function isValidTimeZone(tz) {
  try { dtf(tz); return true; } catch { return false; }
}

/** Wall-clock parts of an instant in a zone. */
function zonedParts(ms, tz) {
  const o = {};
  for (const p of dtf(tz).formatToParts(new Date(ms))) if (p.type !== 'literal') o[p.type] = Number(p.value);
  return { y: o.year, m: o.month, d: o.day, hh: o.hour % 24, mm: o.minute, ss: o.second };
}

/** Offset (ms) of a zone at an instant: local = utc + offset. */
function tzOffsetMs(ms, tz) {
  const p = zonedParts(ms, tz);
  return Date.UTC(p.y, p.m - 1, p.d, p.hh, p.mm, p.ss) - Math.floor(ms / 1000) * 1000;
}

/** Convert a wall-clock time in `tz` to a UTC instant (DST-safe, two-pass). */
function zonedToUtc(y, m, d, hh, mm, tz) {
  const guess = Date.UTC(y, m - 1, d, hh, mm, 0);
  let t = guess - tzOffsetMs(guess, tz);
  t = guess - tzOffsetMs(t, tz);
  return t;
}

/* ------------------------------------------------------------------ schedule */

const DAY = 86400000;
const SCHEDULE_TYPES = ['ALWAYS', 'DAILY', 'EVERY_N_DAYS', 'WEEKLY', 'CUSTOM'];

function parseTimeOfDay(s) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(s || '').trim());
  if (!m) return { hh: 20, mm: 0 };
  return { hh: Math.min(23, Number(m[1])), mm: Math.min(59, Number(m[2])) };
}

function toMs(v) {
  if (v == null || v === '') return null;
  const t = v instanceof Date ? v.getTime() : Date.parse(v);
  return Number.isFinite(t) ? t : null;
}

/** All round start instants (ms) of a recurring schedule inside [fromMs, toMs]. */
function occurrencesBetween(schedule, fromMs, toMsInclusive, anchorFallbackMs = 0) {
  const type = schedule.type;
  const tz = isValidTimeZone(schedule.timezone) ? schedule.timezone : 'UTC';
  const out = [];

  if (type === 'CUSTOM') {
    const list = [];
    if (Array.isArray(schedule.customTimes)) schedule.customTimes.forEach((v) => list.push(toMs(v)));
    if (schedule.anchorAt) list.push(toMs(schedule.anchorAt));
    for (const t of list) if (t != null && t >= fromMs && t <= toMsInclusive) out.push(t);
    return [...new Set(out)].sort((a, b) => a - b);
  }

  const { hh, mm } = parseTimeOfDay(schedule.timeOfDay);
  const n = Math.max(1, Math.floor(Number(schedule.intervalDays) || 1));
  const weekday = Math.min(6, Math.max(0, Math.floor(Number(schedule.weekday) || 0)));
  const anchor = toMs(schedule.anchorAt) ?? anchorFallbackMs;
  const ap = zonedParts(anchor, tz);
  const anchorDay = Date.UTC(ap.y, ap.m - 1, ap.d);

  // walk local calendar days covering the range (+/- 1 day for zone shifts)
  const first = zonedParts(fromMs - DAY, tz);
  let dayMs = Date.UTC(first.y, first.m - 1, first.d);
  const last = zonedParts(toMsInclusive + DAY, tz);
  const lastDay = Date.UTC(last.y, last.m - 1, last.d);
  for (; dayMs <= lastDay; dayMs += DAY) {
    const dt = new Date(dayMs);
    const y = dt.getUTCFullYear(); const m = dt.getUTCMonth() + 1; const d = dt.getUTCDate();
    let ok = false;
    if (type === 'DAILY') ok = true;
    else if (type === 'WEEKLY') ok = dt.getUTCDay() === weekday;
    else if (type === 'EVERY_N_DAYS') {
      const idx = Math.round((dayMs - anchorDay) / DAY);
      ok = ((idx % n) + n) % n === 0;
    }
    if (!ok) continue;
    const start = zonedToUtc(y, m, d, hh, mm, tz);
    if (start >= fromMs && start <= toMsInclusive) out.push(start);
  }
  return out.sort((a, b) => a - b);
}

/**
 * Decide what the referral wheel is doing at `nowMs`.
 * Returns {state, isOpen, roundKey, opensAt, closesAt, nextOpenAt} (ms or null).
 * state: DISABLED | NOT_STARTED | ENDED | OPEN | CLOSED
 * `cfg` = { enabled, startsAt, endsAt, schedule:{type,intervalDays,weekday,timeOfDay,timezone,windowMinutes,anchorAt,customTimes} }
 */
function scheduleState(cfg, nowMs) {
  const base = { state: 'DISABLED', isOpen: false, roundKey: null, opensAt: null, closesAt: null, nextOpenAt: null };
  if (!cfg || !cfg.enabled) return base;
  const startsAt = toMs(cfg.startsAt);
  const endsAt = toMs(cfg.endsAt);
  if (endsAt != null && nowMs >= endsAt) return { ...base, state: 'ENDED' };

  const sch = cfg.schedule || { type: 'ALWAYS' };
  const type = SCHEDULE_TYPES.includes(sch.type) ? sch.type : 'ALWAYS';

  if (startsAt != null && nowMs < startsAt) {
    const next = type === 'ALWAYS' ? startsAt
      : (occurrencesBetween({ ...sch, type }, startsAt, startsAt + 400 * DAY, startsAt)[0] ?? null);
    return { ...base, state: 'NOT_STARTED', nextOpenAt: next };
  }

  if (type === 'ALWAYS') {
    return { ...base, state: 'OPEN', isOpen: true, roundKey: 'always', opensAt: startsAt, closesAt: endsAt };
  }

  const windowMs = Math.max(1, Math.floor(Number(sch.windowMinutes) || 60)) * 60000;
  const horizon = nowMs + (Math.max(1, Number(sch.intervalDays) || 1) + 10) * DAY;
  const occ = occurrencesBetween({ ...sch, type }, nowMs - windowMs - 2 * DAY, horizon, startsAt ?? 0);

  let current = null;
  for (const s of occ) if (s <= nowMs && nowMs < s + windowMs) current = s;
  if (current != null) {
    let closes = current + windowMs;
    if (endsAt != null) closes = Math.min(closes, endsAt);
    return { ...base, state: 'OPEN', isOpen: true, roundKey: new Date(current).toISOString(), opensAt: current, closesAt: closes };
  }
  let next = occ.find((s) => s > nowMs) ?? null;
  if (next != null && endsAt != null && next >= endsAt) next = null;
  return { ...base, state: 'CLOSED', nextOpenAt: next };
}

/** Human label used when the admin did not type one. */
function scheduleLabel(sch) {
  if (!sch) return '';
  if (sch.label) return String(sch.label);
  const t = sch.timeOfDay || '20:00';
  const days = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
  switch (sch.type) {
    case 'ALWAYS': return 'متاحة دائماً خلال فترة الفعالية';
    case 'DAILY': return `يومياً ${t}`;
    case 'EVERY_N_DAYS': return `كل ${Math.max(1, Number(sch.intervalDays) || 1)} أيام ${t}`;
    case 'WEEKLY': return `كل ${days[Math.min(6, Math.max(0, Number(sch.weekday) || 0))]} ${t}`;
    default: return 'مواعيد مخصصة';
  }
}

/* ------------------------------------------------------------------ validation */

/** Normalises & validates the referral wheel config coming from the admin. Throws Error(message) on bad input. */
/** Published participation rules (shown to users instead of the odds; editable by the admin). */
const DEFAULT_TERMS = 'تُحدَّد الجائزة على خادم TIKBOZ فقط بسحب عشوائي آمن وفق احتمالات ثابتة يضبطها فريق TIKBOZ، وهي متطابقة لكل المشاركين في الفئة نفسها، '
  + 'ولا يمكن للتطبيق أو للمستخدم التأثير فيها. تُسجَّل كل نتيجة في سجل غير قابل للتعديل. الجوائز المحدودة الكمية تُسحب من السحب عند نفادها. '
  + 'تُحتسب الإحالة فقط عند تسجيل صديق جديد على جهاز مختلف وتأكيد بريده واستيفائه الشروط؛ الحسابات المكررة أو الوهمية تُلغى.';

function normalizeReferralConfig(input, previous = {}) {
  const src = { ...previous, ...(input || {}) };
  const bool = (v, d) => (typeof v === 'boolean' ? v : d);
  const int = (v, d, lo, hi) => {
    const n = Math.floor(Number(v));
    return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d;
  };
  const iso = (v, name) => {
    if (v == null || v === '') return null;
    const t = Date.parse(v);
    if (!Number.isFinite(t)) throw new Error(`${name}: تاريخ غير صالح`);
    return new Date(t).toISOString();
  };
  const sch = src.schedule || {};
  const type = SCHEDULE_TYPES.includes(sch.type) ? sch.type : 'ALWAYS';
  const tz = sch.timezone || 'UTC';
  if (!isValidTimeZone(tz)) throw new Error('المنطقة الزمنية غير صالحة');
  const tod = String(sch.timeOfDay || '20:00');
  if (!/^\d{1,2}:\d{2}$/.test(tod)) throw new Error('الوقت يجب أن يكون بصيغة HH:MM');
  const elig = src.eligibility || {};
  const lb = src.leaderboard || {};
  const cfg = {
    // v1.8: on by default — an admin who never opened the settings used to leave every user with a "stopped" wheel.
    // A stored `enabled: false` (an explicit admin choice) is kept as it is.
    enabled: bool(src.enabled, true),
    requiredInvites: int(src.requiredInvites, 100, 1, 1000000),
    title: String(src.title || 'عجلة الإحالة').slice(0, 80),
    description: String(src.description || '').slice(0, 400),
    eligibility: {
      minCompletedTasks: int(elig.minCompletedTasks, 0, 0, 100000),
      minAccountAgeHours: int(elig.minAccountAgeHours, 0, 0, 24 * 365),
      blockSameIp: bool(elig.blockSameIp, false),
      blockSameDevice: bool(elig.blockSameDevice, true),
    },
    schedule: {
      type,
      intervalDays: int(sch.intervalDays, 3, 1, 365),
      weekday: int(sch.weekday, 4, 0, 6),
      timeOfDay: tod,
      timezone: tz,
      windowMinutes: int(sch.windowMinutes, 60, 1, 60 * 24 * 30),
      anchorAt: iso(sch.anchorAt, 'anchorAt'),
      customTimes: Array.isArray(sch.customTimes) ? sch.customTimes.map((v) => iso(v, 'customTimes')).filter(Boolean).slice(0, 200) : [],
      label: String(sch.label || '').slice(0, 80),
    },
    startsAt: iso(src.startsAt, 'startsAt'),
    endsAt: iso(src.endsAt, 'endsAt'),
    maxSpinsPerUserPerRound: int(src.maxSpinsPerUserPerRound, 1, 0, 1000),
    leaderboard: {
      enabled: bool(lb.enabled, true),
      size: int(lb.size, 10, 1, 100),
      winnersCount: int(lb.winnersCount, 3, 0, 100),
      visibility: lb.visibility === 'PARTICIPANTS' ? 'PARTICIPANTS' : 'ALL',
      periodStart: iso(lb.periodStart, 'periodStart'),
      periodEnd: iso(lb.periodEnd, 'periodEnd'),
    },
    // v1.8: the chances of winning are NEVER sent to users (admin panel only). Kept as a constant for old panels.
    showOdds: false,
    terms: String(src.terms == null ? DEFAULT_TERMS : src.terms).slice(0, 2000),
    participation: (() => {
      // An older admin screen that only changes "required invites" becomes a single repeating level.
      let partSrc = src.participation;
      if (input && input.participation === undefined && input.requiredInvites !== undefined
        && Number(input.requiredInvites) !== Number(previous.requiredInvites)) {
        partSrc = { ...(previous.participation || {}), levels: [{ referrals: input.requiredInvites, spins: 1 }] };
      }
      const part = normalizeParticipation(partSrc, src.requiredInvites);
      // The epoch is server-owned: a new one starts whenever the rules change (old conversions stay in history).
      // On SAVE `previous` is the stored config, so an epoch sent by a client is ignored. On LOAD (`previous` = {}) the
      // stored epoch is kept as it is — recomputing it there would silently restart the levels of every user.
      const prevPart = previous.participation;
      part.epoch = prevPart ? (participationChanged(prevPart, part) ? (prevPart.epoch || 1) + 1 : (prevPart.epoch || 1)) : (part.epoch || 1);
      return part;
    })(),
    rankPrizes: (Array.isArray(src.rankPrizes) ? src.rankPrizes : []).slice(0, 100).map((r) => ({
      rank: int(r.rank, 1, 1, 100),
      points: String(Math.max(0, Math.floor(Number(r.points) || 0))),
      label: String(r.label || '').slice(0, 80),
    })),
  };
  // v1.7: the legacy single "required invites" field always mirrors the first level (older admin panels / apps)
  cfg.requiredInvites = cfg.participation.levels[0].referrals;
  if (cfg.startsAt && cfg.endsAt && Date.parse(cfg.endsAt) <= Date.parse(cfg.startsAt)) throw new Error('نهاية الفعالية يجب أن تكون بعد بدايتها');
  if (cfg.leaderboard.periodStart && cfg.leaderboard.periodEnd && Date.parse(cfg.leaderboard.periodEnd) <= Date.parse(cfg.leaderboard.periodStart)) throw new Error('نهاية المسابقة يجب أن تكون بعد بدايتها');
  if (type === 'CUSTOM' && !cfg.schedule.anchorAt && !cfg.schedule.customTimes.length) throw new Error('أضف موعداً مخصصاً واحداً على الأقل');
  const ranks = new Set();
  for (const r of cfg.rankPrizes) { if (ranks.has(r.rank)) throw new Error(`المركز ${r.rank} مكرر`); ranks.add(r.rank); }
  return cfg;
}

/* ================================================================== v1.7: prize types, availability, odds, levels */

const PRIZE_TYPES = ['POINTS', 'BONUS_POINTS', 'VIP_DAYS', 'VIP_DISCOUNT', 'VIP_UPGRADE', 'CUSTOM', 'NOTHING'];
/** v2.0: kept in PRIZE_TYPES only so old rows keep their type; never drawable, never creatable. */
const REMOVED_PRIZE_TYPES = ['VIP_DISCOUNT'];
const LEGACY_TYPES = ['POINTS', 'GIFT', 'NOTHING']; // what apps before 1.7 understand
const VIP_POLICIES = ['ADD_TO_END', 'EXTEND_CURRENT', 'UPGRADE_PLAN', 'CONVERT_TO_POINTS'];
const AUDIENCES = ['ALL', 'VIP', 'NON_VIP', 'SELECTED'];
const POINT_TYPES = ['POINTS', 'BONUS_POINTS'];
const VIP_TYPES = ['VIP_DAYS', 'VIP_UPGRADE'];

/** Canonical type of a prize row (GIFT from older versions = CUSTOM). */
function prizeType(p) {
  const t = String((p && p.type) || 'POINTS').toUpperCase();
  if (t === 'GIFT') return 'CUSTOM';
  return PRIZE_TYPES.includes(t) ? t : 'POINTS';
}

/**
 * Why a prize cannot be won by this user right now (null = it can).
 * ctx = { nowMs, isVip, userId, userWins (times this user won it), userIsWinner }
 */
function prizeUnavailableReason(p, ctx) {
  if (!p || p.isActive === false || p.deletedAt) return 'INACTIVE';
  // v2.0: VIP discounts were removed with every purchase (old rows stay for history but can never be won)
  if (REMOVED_PRIZE_TYPES.includes(prizeType(p))) return 'INACTIVE';
  if (positiveWeight(p) === 0) return 'NO_CHANCE';
  const now = ctx.nowMs;
  const start = toMs(p.startsAt); const end = toMs(p.endsAt);
  if (start != null && now < start) return 'NOT_STARTED';
  if (end != null && now >= end) return 'ENDED';
  const audience = AUDIENCES.includes(p.audience) ? p.audience : 'ALL';
  if (audience === 'VIP' && !ctx.isVip) return 'AUDIENCE';
  if (audience === 'NON_VIP' && ctx.isVip) return 'AUDIENCE';
  if (audience === 'SELECTED') {
    const ids = Array.isArray(p.targetUserIds) ? p.targetUserIds.map(String) : [];
    if (!ids.includes(String(ctx.userId))) return 'AUDIENCE';
  }
  if (p.stockTotal != null && Number(p.stockUsed || 0) >= Number(p.stockTotal)) return 'OUT_OF_STOCK';
  if (p.maxWinners != null && Number(p.winnersCount || 0) >= Number(p.maxWinners) && !ctx.userIsWinner) return 'MAX_WINNERS';
  if (p.maxWinsPerUser != null && Number(ctx.userWins || 0) >= Number(p.maxWinsPerUser)) return 'USER_LIMIT';
  return null;
}

/** Basis points (1/100 %) from a percentage with at most 2 decimals; null when invalid. */
function pctToBasisPoints(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n > 100) return null;
  const bp = Math.round(n * 100);
  if (Math.abs(bp - n * 100) > 1e-6) return null; // more than 2 decimals
  return bp;
}

/**
 * Validates the admin odds table. items = [{id, chancePct}] for EVERY active prize of the wheel.
 * The active prizes must add up to exactly 100 %. Returns Map(id -> weight in basis points). Throws Error(message).
 */
function validateOdds(items, activeIds) {
  if (!Array.isArray(items) || !items.length) throw new Error('أرسل نسبة كل جائزة مفعّلة.');
  const seen = new Map();
  for (const it of items) {
    const id = String((it && it.id) || '');
    if (!id) throw new Error('معرّف جائزة ناقص.');
    if (seen.has(id)) throw new Error('جائزة مكررة في الجدول.');
    const bp = pctToBasisPoints(it.chancePct);
    if (bp == null) throw new Error('كل نسبة يجب أن تكون بين 0 و100 وبرقمين عشريين كحد أقصى.');
    seen.set(id, bp);
  }
  const act = [...new Set((activeIds || []).map(String))];
  const missing = act.filter((id) => !seen.has(id));
  if (missing.length) throw new Error('يجب إدخال نسبة لكل جائزة مفعّلة.');
  const unknown = [...seen.keys()].filter((id) => !act.includes(id));
  if (unknown.length) throw new Error('الجدول يحتوي جائزة غير مفعّلة أو غير موجودة.');
  const total = act.reduce((sum, id) => sum + seen.get(id), 0);
  if (total !== 10000) throw new Error(`مجموع نسب الجوائز المفعّلة يجب أن يساوي 100% (المجموع الحالي ${(total / 100).toFixed(2)}%).`);
  if (!act.some((id) => seen.get(id) > 0)) throw new Error('يجب أن تكون لجائزة واحدة على الأقل نسبة أكبر من صفر.');
  return seen;
}

/**
 * v1.10: a custom prize must be an in-app benefit (Google Play: no cash / money-equivalent prizes on a chance-based
 * reward of this app, and the app's declarations say so). Returns the matched term when the text looks like cash, a
 * gift card, crypto or a bank transfer, else null. Deliberately narrow: it never blocks ordinary in-app wording.
 */
const CASH_LIKE = [
  /\b(cash|money|usd|eur|usdt|btc|bitcoin|crypto|paypal|payoneer|binance|bank|iban|western\s*union|gift\s*card|google\s*play\s*card|itunes|amazon\s*card|voucher)\b/i,
  /[$€£]\s*\d|\d\s*[$€£]/,
  /(^|[\s،,.(])(نقدا|نقداً|نقدي|نقدية|نقود|كاش|مال|أموال|اموال|دولار|دولارات|يورو|درهم|دراهم|ريال|دينار|جنيه|بنك|بنكي|حوالة|بايبال|بينانس|عملة رقمية|عملات رقمية|بطاقة هدايا|بطاقة هدية|بطاقة جوجل بلاي|بطاقة شحن|رصيد هاتف|رصيد الهاتف)(?=$|[\s،,.)!؟?])/,
];
function cashLikePrizeTerm(...texts) {
  for (const t of texts) {
    const s = String(t || '');
    for (const re of CASH_LIKE) { const m = s.match(re); if (m) return (m[2] || m[1] || m[0]).trim(); }
  }
  return null;
}

/* ------------------------------------------------------------------ referral participation levels */

/** Admin rules: N qualified referrals => M participations, levels in a cycle, optional repeat. */
function normalizeParticipation(input, legacyRequired) {
  const src = input && typeof input === 'object' ? input : {};
  const int = (v, d, lo, hi) => { const n = Math.floor(Number(v)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
  const fallback = [{ referrals: Math.max(1, Math.floor(Number(legacyRequired) || 3)), spins: 1 }];
  let levels = Array.isArray(src.levels) && src.levels.length ? src.levels : fallback;
  levels = levels.slice(0, 20).map((l) => ({ referrals: int(l && l.referrals, 0, 0, 1000000), spins: int(l && l.spins, 0, 0, 1000) }));
  if (levels.some((l) => l.referrals < 1)) throw new Error('عدد الإحالات في كل مستوى يجب أن يكون 1 أو أكثر.');
  if (levels.some((l) => l.spins < 1)) throw new Error('عدد المشاركات في كل مستوى يجب أن يكون 1 أو أكثر.');
  levels.sort((a, b) => a.referrals - b.referrals);
  for (let i = 1; i < levels.length; i += 1) if (levels[i].referrals === levels[i - 1].referrals) throw new Error('مستويان بنفس عدد الإحالات.');
  let countFrom = null;
  if (src.countFrom != null && src.countFrom !== '') {
    const t = Date.parse(src.countFrom);
    if (!Number.isFinite(t)) throw new Error('countFrom: تاريخ غير صالح');
    countFrom = new Date(t).toISOString();
  }
  return {
    levels,
    repeat: typeof src.repeat === 'boolean' ? src.repeat : true,
    countFrom,
    keepUnusedSpins: typeof src.keepUnusedSpins === 'boolean' ? src.keepUnusedSpins : true,
    unusedSpinsValidDays: int(src.unusedSpinsValidDays, 7, 1, 365),
    epoch: int(src.epoch, 1, 1, 1000000),
  };
}

/** True when two participation rules give different results (=> a new epoch must start). */
function participationChanged(a, b) {
  if (!a || !b) return true;
  return JSON.stringify(a.levels) !== JSON.stringify(b.levels) || a.repeat !== b.repeat || (a.countFrom || null) !== (b.countFrom || null);
}

/**
 * Pure accounting of referral levels.
 *   rules     = normalizeParticipation(...)
 *   available = counted referrals not yet converted into participations (>= 0)
 *   last      = last converted level in the current epoch {cycle, level} or null
 * Returns { grants:[{cycle, level, spins, referralsUsed}], remaining, next:{cycle, level, increment, spins, threshold}|null }
 * `next` = the level to reach after the grants (null when the rules are exhausted, i.e. no repeat and all levels done).
 */
function referralConversions(rules, available, last) {
  const levels = rules.levels;
  let cycle = 0; let level = 0;
  if (last) { level = last.level + 1; cycle = last.cycle; if (level >= levels.length) { level = 0; cycle += 1; } }
  const exhausted = () => !rules.repeat && cycle >= 1;
  const inc = (j) => levels[j].referrals - (j > 0 ? levels[j - 1].referrals : 0);
  let rem = Math.max(0, Math.floor(Number(available) || 0));
  const grants = [];
  while (!exhausted() && rem >= inc(level) && grants.length < 10000) {
    grants.push({ cycle, level, spins: levels[level].spins, referralsUsed: inc(level) });
    rem -= inc(level);
    level += 1;
    if (level >= levels.length) { level = 0; cycle += 1; }
  }
  const next = exhausted() ? null : { cycle, level, increment: inc(level), spins: levels[level].spins, threshold: levels[level].referrals };
  return { grants, remaining: rem, next };
}

module.exports = {
  chancePcts, pickWeighted, inviteAccounting,
  isValidTimeZone, zonedToUtc, zonedParts, occurrencesBetween, scheduleState, scheduleLabel,
  normalizeReferralConfig, SCHEDULE_TYPES, DEFAULT_TERMS,
  // v1.7
  PRIZE_TYPES, LEGACY_TYPES, VIP_POLICIES, AUDIENCES, POINT_TYPES, VIP_TYPES,
  prizeType, prizeUnavailableReason, REMOVED_PRIZE_TYPES, pctToBasisPoints, validateOdds,
  normalizeParticipation, participationChanged, referralConversions, positiveWeight,
  cashLikePrizeTerm,
};
