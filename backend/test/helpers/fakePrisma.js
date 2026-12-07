/**
 * Minimal in-memory stand-in for the Prisma client, used ONLY by offline tests.
 * It implements the exact subset of the API the TIKBOZ services use, including unique constraints
 * (error code P2002), atomic increments, groupBy/aggregate and serialised interactive transactions
 * with rollback (emulating row locks). It is NOT a database: results prove the application logic,
 * not PostgreSQL behaviour (that is covered separately by the SQL migration test).
 */
const crypto = require('crypto');

const UNIQUE = {
  user: [['email'], ['referralCode'], ['deviceId'], ['fcmToken']],
  referralInvite: [['refereeId']],
  referralSpin: [['requestId']],
  spinLog: [['requestId']],
  referralWheelRound: [['roundKey']],
  referralContestAward: [['contestKey', 'rank'], ['contestKey', 'userId']],
  appSetting: [['key']],
  dailyUsage: [['userId', 'dayKey']],
  refreshToken: [['token']],
  pointLog: [['idempotencyKey']],
  pointBatch: [['idempotencyKey']],
  purchase: [['providerRef']],
  paymentEvent: [['provider', 'eventId']],
  vipRewardClaim: [['userId', 'kind', 'dayKey']],
  referralAdjustment: [['idempotencyKey']],
  referralMilestoneAward: [['userId', 'milestone']],
  appRelease: [['build']],
  pointPackage: [['slug']],
  // v1.7
  wheelReward: [['spinId'], ['idempotencyKey']],
  wheelSpinCredit: [['idempotencyKey']],
};
const DEFAULTS = {
  user: () => ({ role: 'USER', status: 'ACTIVE', points: 0n, totalEarned: 0n, totalSpent: 0n, emailVerified: false, emailVerifiedAt: null, authProvider: 'PASSWORD', sessionVersion: 0, deletedAt: null, signupIp: null, deviceId: null, fcmToken: null, referredById: null, freezeUntil: null, banReason: null, avatarUrl: null, gender: null, countryCode: null, lastIp: null, lastLoginAt: null, adminPermissions: null, vipProUntil: null, referralAdjustTotal: 0, referralAdjustReward: 0, vipPlanKey: null }),
  emailOtp: () => ({ attempts: 0, consumedAt: null, requestIp: null }),
  referralInvite: () => ({ status: 'PENDING', rejectReason: null, qualifiedAt: null, isLegacy: false }),
  referralWheelPrize: () => ({ points: 0n, type: 'POINTS', giftText: null, weight: 10, color: '#7c4dff', isActive: true, sortOrder: 0, stockTotal: null, stockUsed: 0, maxWinners: null, winnersCount: 0, maxWinsPerUser: null, startsAt: null, endsAt: null, audience: null, targetUserIds: null, isOffer: false, deletedAt: null, vipDays: null, vipPlanKey: null, discountPct: null, rewardValidDays: null, existingVipPolicy: null, fallbackPoints: null, description: null, imageUrl: null, icon: null }),
  wheelPrize: () => ({ points: 0n, type: 'POINTS', giftText: null, weight: 10, color: '#ff3b5c', isActive: true, sortOrder: 0, stockTotal: null, stockUsed: 0, maxWinners: null, winnersCount: 0, maxWinsPerUser: null, startsAt: null, endsAt: null, audience: null, targetUserIds: null, isOffer: false, deletedAt: null, vipDays: null, vipPlanKey: null, discountPct: null, rewardValidDays: null, existingVipPolicy: null, fallbackPoints: null, description: null, imageUrl: null, icon: null }),
  spinLog: () => ({ isExtraSpin: false, requestId: null, prizeType: null, prizeLabel: null, rewardId: null, source: null, creditId: null }),
  referralSpin: () => ({ invitesConsumed: 0, prizeType: null, rewardId: null, creditId: null }),
  wheelReward: () => ({ spinId: null, prizeId: null, points: 0n, vipDays: null, vipPlanKey: null, discountPct: null, giftText: null, policyApplied: null, vipSubscriptionId: null, vipUntilAfter: null, expiresAt: null, deliveredAt: null, usedAt: null, usedRef: null, source: 'SPIN', correctsId: null, actorId: null, reason: null, isOffer: false, idempotencyKey: null, updatedAt: new Date() }),
  wheelSpinCredit: () => ({ usedCount: 0, referralsUsed: 0, epoch: null, cycle: null, level: null, expiresAt: null, actorId: null, reason: null, idempotencyKey: null, updatedAt: new Date() }),
  dailyUsage: () => ({ wheelDailySpinsUsed: 0, wheelExtraSpinsEarned: 0, wheelExtraSpinsUsed: 0, wheelPointsWon: 0n }),
  referralWheelRound: () => ({ endsAt: null, notifiedAt: null }),
  campaign: () => ({ status: 'ACTIVE' }),
  task: () => ({ status: 'PENDING' }),
  passwordResetToken: () => ({ attempts: 0, status: 'PENDING', usedAt: null }),
  refreshToken: () => ({ revoked: false }),
  pointLog: () => ({ refType: null, refId: null, note: null, actorId: null, balanceBefore: null, kind: null, idempotencyKey: null, batchId: null }),
  pointBatch: () => ({ kind: 'BULK_GRANT', status: 'PENDING', totalUsers: 0, processedUsers: 0, grantedUsers: 0, skippedUsers: 0, totalPoints: 0n, lastError: null, finishedAt: null, updatedAt: new Date() }),
  purchase: () => ({ status: 'PENDING', offerId: null, reference: null, approvedById: null, approvedAt: null, notes: null, providerRef: null, failedAt: null, cancelledAt: null, refundedAt: null, refundShortfall: 0n, updatedAt: new Date() }),
  pointPackage: () => ({ currency: 'USD', bonusPoints: 0n, isActive: true, sortOrder: 0, description: null, badge: null, discountPct: 0, offerStartsAt: null, offerEndsAt: null }),
  paymentEvent: () => ({ status: 'RECEIVED', purchaseId: null, error: null, processedAt: null }),
  vipSubscription: () => ({ priceCents: 1000, currency: 'USD', status: 'PENDING', method: 'manual_transfer', reference: null, planKey: null, notes: null, startsAt: null, expiresAt: null, kind: null, durationDays: null, actorId: null, suspendedAt: null, remainingMs: null, cancelledAt: null, updatedAt: new Date() }),
  emailLog: () => ({ userId: null, providerMessageId: null, errorCode: null, errorMessage: null, refType: null, refId: null }),
  referralAdjustment: () => ({ countsForRewards: false, rewardGranted: false, rewardPoints: 0n }),
  appRelease: () => ({ notesAr: null, notesEn: null, forceUpdate: false, minSupportedBuild: null, downloadUrl: null, playUrl: null, createdById: null }),
  adminLog: () => ({ targetId: null, meta: null }),
};
// Relations the services/controllers `include`; an unknown relation throws so tests can never pass on silently-missing joins.
const RELATIONS = {
  spinLog: { user: ['userId', 'user'], prize: ['prizeId', 'wheelPrize'] },
  referralSpin: { user: ['userId', 'user'] },
  wheelReward: { user: ['userId', 'user'] },
  referralInvite: { referrer: ['referrerId', 'user'], referee: ['refereeId', 'user'] },
  referralContestAward: { user: ['userId', 'user'] },
  pointLog: { user: ['userId', 'user'] },
  purchase: { user: ['userId', 'user'], package: ['packageId', 'pointPackage'] },
  vipSubscription: { user: ['userId', 'user'] },
  referralAdjustment: { user: ['userId', 'user'] },
  adminLog: { actor: ['actorId', 'user'] },
  passwordResetToken: { user: ['userId', 'user'] },
};
const MODELS = ['user', 'emailOtp', 'referralInvite', 'referralWheelPrize', 'referralSpin', 'referralWheelRound', 'referralContestAward', 'wheelPrize', 'pointPackage', 'spinLog', 'appSetting', 'pointLog', 'notification', 'refreshToken', 'deviceToken', 'passwordResetToken', 'adImpression', 'rewardSession', 'dailyUsage', 'campaign', 'task', 'adminLog', 'pointBatch', 'purchase', 'paymentEvent', 'vipSubscription', 'vipRewardClaim', 'emailLog', 'referralAdjustment', 'referralMilestoneAward', 'appRelease', 'offer', 'wheelReward', 'wheelSpinCredit'];

const ms = (v) => (v instanceof Date ? v.getTime() : v);
const cmp = (a, b) => {
  a = ms(a); b = ms(b);
  if (a == null || b == null) return a == null && b == null ? 0 : a == null ? -1 : 1;
  return a < b ? -1 : a > b ? 1 : 0;
};

function fieldMatch(val, cond) {
  if (cond === null || typeof cond !== 'object' || cond instanceof Date || typeof cond === 'bigint') return cmp(val, cond) === 0 && (val == null) === (cond == null);
  for (const [op, c] of Object.entries(cond)) {
    if (op === 'mode') continue;
    if (op === 'equals' && !(val === c || cmp(val, c) === 0)) return false;
    if (op === 'not' && fieldMatch(val, c)) return false;
    if (op === 'in' && !c.some((x) => cmp(val, x) === 0)) return false;
    if (op === 'notIn' && c.some((x) => cmp(val, x) === 0)) return false;
    if (op === 'gt' && !(val != null && cmp(val, c) > 0)) return false;
    if (op === 'gte' && !(val != null && cmp(val, c) >= 0)) return false;
    if (op === 'lt' && !(val != null && cmp(val, c) < 0)) return false;
    if (op === 'lte' && !(val != null && cmp(val, c) <= 0)) return false;
    if (op === 'contains' && !String(val ?? '').toLowerCase().includes(String(c).toLowerCase())) return false;
  }
  return true;
}
function matches(row, where, name, getState) {
  if (!where) return true;
  for (const [k, v] of Object.entries(where)) {
    if (k === 'OR') { if (!v.some((w) => matches(row, w, name, getState))) return false; continue; }
    if (k === 'AND') { if (!(Array.isArray(v) ? v : [v]).every((w) => matches(row, w, name, getState))) return false; continue; }
    if (k === 'NOT') { if ((Array.isArray(v) ? v : [v]).some((w) => matches(row, w, name, getState))) return false; continue; }
    if (v && typeof v === 'object' && !(v instanceof Date) && typeof v !== 'bigint' && !Object.keys(v).some((o) => /^(equals|not|in|notIn|gt|gte|lt|lte|contains|mode)$/.test(o))) {
      // compound unique key such as userId_dayKey
      if (k.includes('_')) { if (!matches(row, v, name, getState)) return false; continue; }
      // to-one relation filter, e.g. { user: { OR: [...] } }
      const def = name && RELATIONS[name] && RELATIONS[name][k];
      if (def && getState) {
        const target = getState()[def[1]].find((r) => r.id === row[def[0]]);
        if (!target || !matches(target, v, def[1], getState)) return false;
        continue;
      }
      throw new Error(`fakePrisma: unsupported relation filter ${name}.${k}`);
    }
    if (!fieldMatch(row[k], v)) return false;
  }
  return true;
}
const flatWhere = (w) => { const o = {}; for (const [k, v] of Object.entries(w || {})) { if (k.includes('_') && v && typeof v === 'object' && !(v instanceof Date)) Object.assign(o, v); else o[k] = v; } return o; };

function createFakePrisma() {
  let state = {}; MODELS.forEach((m) => { state[m] = []; });
  let queue = Promise.resolve();
  const clone = (r) => (r ? { ...r } : r);
  const project = (row, select) => { if (!select) return { ...row }; const o = {}; for (const k of Object.keys(select)) if (select[k]) o[k] = row[k]; return o; };
  function withIncludes(name, row, include) {
    if (!include || !row) return row;
    const out = { ...row };
    for (const [rel, spec] of Object.entries(include)) {
      if (!spec) continue;
      const def = (RELATIONS[name] || {})[rel];
      if (!def) throw new Error(`fakePrisma: include of unknown relation ${name}.${rel}`);
      const target = state[def[1]].find((r) => r.id === row[def[0]]) || null;
      out[rel] = target ? project(target, spec && spec.select) : null;
    }
    return out;
  }

  function checkUnique(name, rows, row, ignoreId) {
    for (const cols of UNIQUE[name] || []) {
      if (cols.some((c) => row[c] == null)) continue;
      if (rows.some((r) => r.id !== ignoreId && cols.every((c) => cmp(r[c], row[c]) === 0))) {
        const e = new Error(`Unique constraint failed on ${cols.join(',')}`); e.code = 'P2002'; e.meta = { target: cols }; throw e;
      }
    }
  }
  function applyData(row, data) {
    for (const [k, v] of Object.entries(data || {})) {
      if (v === undefined) continue;
      if (v && typeof v === 'object' && !(v instanceof Date) && typeof v !== 'bigint' && 'increment' in v) row[k] = (typeof row[k] === 'bigint' ? row[k] + BigInt(v.increment) : (row[k] || 0) + v.increment);
      else if (v && typeof v === 'object' && !(v instanceof Date) && typeof v !== 'bigint' && 'decrement' in v) row[k] = (typeof row[k] === 'bigint' ? row[k] - BigInt(v.decrement) : (row[k] || 0) - v.decrement);
      else if (v && typeof v === 'object' && !(v instanceof Date) && typeof v !== 'bigint' && 'set' in v) row[k] = v.set;
      else row[k] = v;
    }
  }
  function sortRows(rows, orderBy) {
    const list = Array.isArray(orderBy) ? orderBy : orderBy ? [orderBy] : [];
    if (!list.length) return rows;
    return [...rows].sort((a, b) => {
      for (const o of list) { const [f, d] = Object.entries(o)[0]; const c = cmp(a[f], b[f]); if (c) return d === 'desc' ? -c : c; }
      return 0;
    });
  }

  function model(name) {
    const rows = () => state[name];
    const match = (r, w) => matches(r, w, name, () => state);
    const api = {
      async findUnique({ where, include }) { const w = flatWhere(where); return withIncludes(name, clone(rows().find((r) => match(r, w)) || null), include); },
      async findFirst({ where, orderBy, include } = {}) { return withIncludes(name, clone(sortRows(rows().filter((r) => match(r, where)), orderBy)[0] || null), include); },
      async findMany({ where, orderBy, skip = 0, take, include } = {}) { let l = sortRows(rows().filter((r) => match(r, where)), orderBy).slice(skip); if (take != null) l = l.slice(0, take); return l.map((r) => withIncludes(name, clone(r), include)); },
      async count({ where } = {}) { return rows().filter((r) => match(r, where)).length; },
      async create({ data }) {
        const row = { id: crypto.randomUUID(), createdAt: new Date(), ...(DEFAULTS[name] ? DEFAULTS[name]() : {}), ...data };
        for (const k of Object.keys(row)) if (row[k] === undefined) delete row[k];
        checkUnique(name, rows(), row, null); rows().push(row); return clone(row);
      },
      async update({ where, data }) {
        const w = flatWhere(where); const row = rows().find((r) => match(r, w));
        if (!row) { const e = new Error('Record not found'); e.code = 'P2025'; throw e; }
        const next = { ...row }; applyData(next, data); checkUnique(name, rows(), next, row.id); Object.assign(row, next); return clone(row);
      },
      async updateMany({ where, data }) { const hit = rows().filter((r) => match(r, where)); hit.forEach((r) => applyData(r, data)); return { count: hit.length }; },
      async upsert({ where, create, update }) { const found = await api.findUnique({ where }); return found ? api.update({ where, data: update }) : api.create({ data: { ...flatWhere(where), ...create } }); },
      async delete({ where }) { const w = flatWhere(where); const i = rows().findIndex((r) => match(r, w)); if (i < 0) { const e = new Error('nf'); e.code = 'P2025'; throw e; } return rows().splice(i, 1)[0]; },
      async deleteMany({ where } = {}) { const keep = rows().filter((r) => !match(r, where)); const n = rows().length - keep.length; state[name] = keep; return { count: n }; },
      async aggregate({ where, _sum, _count } = {}) {
        const l = rows().filter((r) => match(r, where)); const out = {};
        if (_count) out._count = { _all: l.length };
        if (_sum) { out._sum = {}; for (const f of Object.keys(_sum)) { const vals = l.map((r) => r[f]).filter((v) => v != null); out._sum[f] = vals.length ? vals.reduce((a, b) => (typeof b === 'bigint' ? BigInt(a) + b : a + b), typeof vals[0] === 'bigint' ? 0n : 0) : null; } }
        return out;
      },
      async groupBy({ by, where, _count, _sum, _min, _max, orderBy, take }) {
        const groups = new Map();
        for (const r of rows().filter((x) => match(x, where))) { const key = by.map((b) => ms(r[b])).join('|'); if (!groups.has(key)) groups.set(key, []); groups.get(key).push(r); }
        let out = [...groups.values()].map((l) => {
          const g = {}; by.forEach((b) => { g[b] = l[0][b]; });
          if (_count) g._count = { _all: l.length };
          if (_sum) { g._sum = {}; for (const f of Object.keys(_sum)) { const v = l.map((r) => r[f]).filter((x) => x != null); g._sum[f] = v.length ? v.reduce((a, b) => (typeof b === 'bigint' ? BigInt(a) + b : a + b), typeof v[0] === 'bigint' ? 0n : 0) : null; } }
          if (_min) { g._min = {}; for (const f of Object.keys(_min)) { const v = l.map((r) => r[f]).filter((x) => x != null).sort(cmp); g._min[f] = v[0] ?? null; } }
          if (_max) { g._max = {}; for (const f of Object.keys(_max)) { const v = l.map((r) => r[f]).filter((x) => x != null).sort(cmp); g._max[f] = v.length ? v[v.length - 1] : null; } }
          return g;
        });
        const o = Array.isArray(orderBy) ? orderBy[0] : orderBy;
        if (o && o._count) { const [, d] = Object.entries(o._count)[0]; out.sort((a, b) => (d === 'desc' ? b._count._all - a._count._all : a._count._all - b._count._all)); }
        return take != null ? out.slice(0, take) : out;
      },
    };
    return api;
  }

  const db = {};
  MODELS.forEach((m) => { db[m] = model(m); });
  db.$queryRaw = async () => [];
  db.$executeRaw = async () => 0;

  db.$transaction = (arg) => {
    if (Array.isArray(arg)) return Promise.all(arg);
    const run = queue.then(async () => {
      const snap = structuredClone(state);
      const tx = Object.create(db); tx.$transaction = undefined; // like Prisma's interactive tx client
      try { return await arg(tx); } catch (e) { state = snap; throw e; }
    });
    queue = run.catch(() => {});
    return run;
  };
  db._state = () => state;
  db._reset = () => { MODELS.forEach((m) => { state[m] = []; }); };
  return db;
}

module.exports = { createFakePrisma };
