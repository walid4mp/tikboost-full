/**
 * Main lucky wheel. The server alone decides the prize (CSPRNG weighted pick), checks the admin
 * rules (enabled / dates / plays per period / total plays) and pays the reward atomically with
 * the spin row. `requestId` makes a retry return the SAME result instead of paying twice.
 */
const prisma = require('../config/db');
const { AppError } = require('../utils/errors');
const { adjustPoints } = require('./points.service');
const { getSettings, getOrCreateDailyUsage } = require('./appSettings.service');
const { lockUser, publicPrize } = require('./referralWheel.service');
const E = require('./wheelEngine');

const CONFIG_KEY = 'lucky_wheel_config';
const REQUEST_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;

function normalizeLuckyConfig(input, defaults) {
  const src = { ...defaults, ...(input || {}) };
  const int = (v, d, lo, hi) => { const n = Math.floor(Number(v)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
  const iso = (v, name) => {
    if (v == null || v === '') return null;
    const t = Date.parse(v);
    if (!Number.isFinite(t)) throw new Error(`${name}: تاريخ غير صالح`);
    return new Date(t).toISOString();
  };
  const cfg = {
    enabled: typeof src.enabled === 'boolean' ? src.enabled : true,
    startsAt: iso(src.startsAt, 'startsAt'),
    endsAt: iso(src.endsAt, 'endsAt'),
    dailySpinsLimit: int(src.dailySpinsLimit, 1, 1, 100),
    periodHours: int(src.periodHours, 24, 1, 24 * 90),
    maxTotalSpinsPerUser: int(src.maxTotalSpinsPerUser, 0, 0, 1000000),
    maxExtraSpinsPerDay: int(src.maxExtraSpinsPerDay, 3, 0, 100),
    confettiThreshold: int(src.confettiThreshold, 250, 0, 1000000000),
  };
  if (cfg.startsAt && cfg.endsAt && Date.parse(cfg.endsAt) <= Date.parse(cfg.startsAt)) throw new Error('نهاية الفعالية يجب أن تكون بعد بدايتها');
  return cfg;
}

async function defaultsFromSettings() {
  const s = await getSettings();
  return { dailySpinsLimit: s.wheel.dailySpinsLimit, maxExtraSpinsPerDay: s.wheel.maxExtraSpinsPerDay, confettiThreshold: s.wheel.confettiThreshold };
}

async function getConfig() {
  const [row, defaults] = await Promise.all([prisma.appSetting.findUnique({ where: { key: CONFIG_KEY } }), defaultsFromSettings()]);
  return normalizeLuckyConfig(row?.valueJson || {}, defaults);
}

async function saveConfig(input) {
  const prev = await getConfig();
  let cfg;
  try { cfg = normalizeLuckyConfig(input, prev); } catch (e) { throw new AppError(e.message, 400, 'CONFIG_INVALID'); }
  const valueJson = JSON.parse(JSON.stringify(cfg));
  await prisma.appSetting.upsert({ where: { key: CONFIG_KEY }, create: { key: CONFIG_KEY, valueJson }, update: { valueJson } });
  return { before: prev, after: cfg };
}

function wheelState(cfg, nowMs) {
  if (!cfg.enabled) return 'DISABLED';
  if (cfg.startsAt && nowMs < Date.parse(cfg.startsAt)) return 'NOT_STARTED';
  if (cfg.endsAt && nowMs >= Date.parse(cfg.endsAt)) return 'ENDED';
  return 'OPEN';
}

/** Pure: plays used inside the rolling period and when the next play frees up. */
function periodUsage(regularSpinTimesMs, nowMs, cfg) {
  const windowMs = cfg.periodHours * 3600000;
  const inWindow = regularSpinTimesMs.filter((t) => nowMs - t < windowMs).sort((a, b) => a - b);
  const used = inWindow.length;
  const remaining = Math.max(0, cfg.dailySpinsLimit - used);
  const nextAvailableAt = remaining > 0 ? null : new Date(inWindow[used - cfg.dailySpinsLimit] + windowMs).toISOString();
  return { used, remaining, nextAvailableAt };
}

async function userStatus(client, userId, cfg, nowMs, usageRow) {
  const since = new Date(nowMs - cfg.periodHours * 3600000);
  const [recent, total] = await Promise.all([
    client.spinLog.findMany({ where: { userId, isExtraSpin: false, createdAt: { gt: since } }, select: { createdAt: true } }),
    client.spinLog.count({ where: { userId } }),
  ]);
  const p = periodUsage(recent.map((r) => r.createdAt.getTime()), nowMs, cfg);
  const extra = usageRow ? Math.max(0, Number(usageRow.wheelExtraSpinsEarned || 0) - Number(usageRow.wheelExtraSpinsUsed || 0)) : 0;
  return {
    enabled: cfg.enabled, startsAt: cfg.startsAt, endsAt: cfg.endsAt, state: wheelState(cfg, nowMs),
    playsAllowed: cfg.dailySpinsLimit, playsUsed: p.used, playsRemaining: p.remaining, periodHours: cfg.periodHours,
    nextAvailableAt: p.nextAvailableAt, extraSpinsAvailable: extra, totalSpinsAllowed: cfg.maxTotalSpinsPerUser, totalSpinsUsed: total,
  };
}

async function listPrizes() {
  const prizes = await prisma.wheelPrize.findMany({ where: { isActive: true }, orderBy: { sortOrder: 'asc' } });
  const pct = E.chancePcts(prizes);
  return prizes.map((p, i) => publicPrize(p, pct[i]));
}

async function spin(userId, { requestId, useExtraSpin = false }, nowMs = Date.now()) {
  if (!REQUEST_ID_RE.test(String(requestId || ''))) throw new AppError('requestId مطلوب (8-64 حرفاً).', 400, 'REQUEST_ID_REQUIRED');
  const cfg = await getConfig();

  const buildReplay = async (rec) => {
    if (rec.userId !== userId) throw new AppError('requestId مستخدم من حساب آخر.', 409, 'REQUEST_ID_CONFLICT');
    const [prize, user, usage] = await Promise.all([
      prisma.wheelPrize.findUnique({ where: { id: rec.prizeId } }), prisma.user.findUnique({ where: { id: userId } }), getOrCreateDailyUsage(userId),
    ]);
    return {
      success: true, replayed: true, prize: publicPrize(prize, null), points: String(rec.points), balance: String(user.points),
      isExtraSpin: rec.isExtraSpin, confetti: Number(rec.points) >= cfg.confettiThreshold, status: await userStatus(prisma, userId, cfg, nowMs, usage),
    };
  };

  const prior = await prisma.spinLog.findUnique({ where: { requestId } });
  if (prior) return buildReplay(prior);

  const state = wheelState(cfg, nowMs);
  if (state === 'DISABLED') throw new AppError('عجلة الحظ متوقفة حالياً.', 403, 'WHEEL_DISABLED');
  if (state === 'NOT_STARTED') throw new AppError('لم تبدأ فعالية العجلة بعد.', 403, 'WHEEL_NOT_STARTED').withData({ startsAt: cfg.startsAt });
  if (state === 'ENDED') throw new AppError('انتهت فعالية العجلة.', 403, 'WHEEL_ENDED').withData({ endsAt: cfg.endsAt });

  const prizes = (await prisma.wheelPrize.findMany({ where: { isActive: true }, orderBy: { sortOrder: 'asc' } }));
  const chosen = E.pickWeighted(prizes);
  if (!chosen) throw new AppError('لا توجد جوائز مفعّلة للعجلة.', 503, 'NO_PRIZES');
  const credit = (chosen.type || 'POINTS') === 'POINTS' ? BigInt(chosen.points) : 0n;
  const usage0 = await getOrCreateDailyUsage(userId); // makes sure today's row exists (dayKey)

  let out;
  try {
    out = await prisma.$transaction(async (tx) => {
      await lockUser(tx, userId);
      const dup = await tx.spinLog.findUnique({ where: { requestId } });
      if (dup) return { dup };

      if (cfg.maxTotalSpinsPerUser > 0) {
        const total = await tx.spinLog.count({ where: { userId } });
        if (total >= cfg.maxTotalSpinsPerUser) throw new AppError('وصلت إلى الحد الأقصى لمرات اللعب.', 429, 'TOTAL_SPIN_LIMIT');
      }
      const daily = await tx.dailyUsage.findUnique({ where: { userId_dayKey: { userId, dayKey: usage0.dayKey } } });
      if (!daily) throw new AppError('Daily usage not found', 500);
      if (useExtraSpin) {
        const available = Number(daily.wheelExtraSpinsEarned || 0) - Number(daily.wheelExtraSpinsUsed || 0);
        if (available <= 0) throw new AppError('لا توجد تدويرات إضافية متاحة حالياً.', 429, 'NO_EXTRA_SPINS');
      } else {
        const st = await userStatus(tx, userId, cfg, nowMs, daily);
        if (st.playsRemaining <= 0) throw new AppError('لقد استخدمت جميع تدويراتك المسموحة.', 429, 'DAILY_SPIN_LIMIT').withData({ nextAvailableAt: st.nextAvailableAt });
      }

      const rec = await tx.spinLog.create({ data: { userId, prizeId: chosen.id, points: credit, isExtraSpin: !!useExtraSpin, requestId } });
      await tx.dailyUsage.update({
        where: { userId_dayKey: { userId, dayKey: usage0.dayKey } },
        data: {
          wheelDailySpinsUsed: useExtraSpin ? undefined : { increment: 1 },
          wheelExtraSpinsUsed: useExtraSpin ? { increment: 1 } : undefined,
          wheelPointsWon: { increment: credit },
        },
      });
      let user;
      if (credit > 0n) user = await adjustPoints(userId, credit, 'SPIN_REWARD', { refType: 'WheelPrize', refId: chosen.id, note: `Lucky wheel: ${chosen.label}` }, tx);
      else user = await tx.user.findUnique({ where: { id: userId } });
      return { rec, user };
    }, { timeout: 15000, maxWait: 10000 });
  } catch (e) {
    if (e && e.code === 'P2002') {
      const again = await prisma.spinLog.findUnique({ where: { requestId } });
      if (again) return buildReplay(again);
    }
    throw e;
  }
  if (out.dup) return buildReplay(out.dup);

  const usage = await getOrCreateDailyUsage(userId);
  return {
    success: true, replayed: false, prize: publicPrize(chosen, null), points: String(credit), balance: String(out.user.points),
    isExtraSpin: !!useExtraSpin, confetti: Number(credit) >= cfg.confettiThreshold, status: await userStatus(prisma, userId, cfg, nowMs, usage),
  };
}

module.exports = { CONFIG_KEY, normalizeLuckyConfig, getConfig, saveConfig, wheelState, periodUsage, userStatus, listPrizes, spin };
