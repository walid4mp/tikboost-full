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
    enabled: bool(src.enabled, false),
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
    rankPrizes: (Array.isArray(src.rankPrizes) ? src.rankPrizes : []).slice(0, 100).map((r) => ({
      rank: int(r.rank, 1, 1, 100),
      points: String(Math.max(0, Math.floor(Number(r.points) || 0))),
      label: String(r.label || '').slice(0, 80),
    })),
  };
  if (cfg.startsAt && cfg.endsAt && Date.parse(cfg.endsAt) <= Date.parse(cfg.startsAt)) throw new Error('نهاية الفعالية يجب أن تكون بعد بدايتها');
  if (cfg.leaderboard.periodStart && cfg.leaderboard.periodEnd && Date.parse(cfg.leaderboard.periodEnd) <= Date.parse(cfg.leaderboard.periodStart)) throw new Error('نهاية المسابقة يجب أن تكون بعد بدايتها');
  if (type === 'CUSTOM' && !cfg.schedule.anchorAt && !cfg.schedule.customTimes.length) throw new Error('أضف موعداً مخصصاً واحداً على الأقل');
  const ranks = new Set();
  for (const r of cfg.rankPrizes) { if (ranks.has(r.rank)) throw new Error(`المركز ${r.rank} مكرر`); ranks.add(r.rank); }
  return cfg;
}

module.exports = {
  chancePcts, pickWeighted, inviteAccounting,
  isValidTimeZone, zonedToUtc, zonedParts, occurrencesBetween, scheduleState, scheduleLabel,
  normalizeReferralConfig, SCHEDULE_TYPES,
};
