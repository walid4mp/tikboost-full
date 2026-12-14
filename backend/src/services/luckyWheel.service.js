/**
 * Main lucky wheel. The server alone decides the prize (CSPRNG weighted pick), checks the admin
 * rules (enabled / dates / plays per period / total plays / participations) and delivers the reward
 * (points, VIP, discount, custom gift) atomically with the spin row. `requestId` makes a retry return
 * the SAME result instead of delivering twice. (v1.7: prize types + rewards wallet, see wheelRewards.service.)
 */
const prisma = require('../config/db');
const { AppError } = require('../utils/errors');
const { getSettings, getOrCreateDailyUsage } = require('./appSettings.service');
const crypto = require('crypto');
const { lockUser } = require('./referralWheel.service');
const E = require('./wheelEngine');
const R = require('./wheelRewards.service');
const vipService = require('./vip.service');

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
    // v1.8: published participation rules (the odds themselves are never sent to users)
    terms: String(src.terms == null ? E.DEFAULT_TERMS : src.terms).slice(0, 2000),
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
  const [recent, total, credits] = await Promise.all([
    // only the plays of the period count here (a participation granted by the admin is a separate counter)
    client.spinLog.findMany({ where: { userId, isExtraSpin: false, createdAt: { gt: since }, OR: [{ source: null }, { source: 'DAILY' }] }, select: { createdAt: true } }),
    client.spinLog.count({ where: { userId } }),
    R.creditBalance(client, userId, 'LUCKY', new Date(nowMs)),
  ]);
  const p = periodUsage(recent.map((r) => r.createdAt.getTime()), nowMs, cfg);
  const extra = usageRow ? Math.max(0, Number(usageRow.wheelExtraSpinsEarned || 0) - Number(usageRow.wheelExtraSpinsUsed || 0)) : 0;
  const capLeft = cfg.maxTotalSpinsPerUser > 0 ? Math.max(0, cfg.maxTotalSpinsPerUser - total) : null;
  const sum = p.remaining + extra + credits;
  return {
    enabled: cfg.enabled, startsAt: cfg.startsAt, endsAt: cfg.endsAt, state: wheelState(cfg, nowMs),
    playsAllowed: cfg.dailySpinsLimit, playsUsed: p.used, playsRemaining: p.remaining, periodHours: cfg.periodHours,
    nextAvailableAt: p.nextAvailableAt, extraSpinsAvailable: extra, totalSpinsAllowed: cfg.maxTotalSpinsPerUser, totalSpinsUsed: total,
    // v1.7: participations granted by the admin + one number the app can show ("محاولات متبقية")
    creditsAvailable: credits, spinsAvailable: capLeft == null ? sum : Math.min(sum, capLeft),
  };
}

/** Segments for this user (what can be won right now) — the app draws exactly these, the server draws among them. */
async function prizesFor(userId, nowMs = Date.now()) {
  const prizes = await R.loadPrizes(prisma, 'LUCKY');
  if (!userId) return R.segmentsView(prizes.filter((p) => E.prizeUnavailableReason(p, { nowMs, isVip: false, userId: null, userWins: 0 }) === null));
  const { pool } = await R.availableFor(prisma, 'LUCKY', userId, prizes, nowMs);
  return R.segmentsView(pool);
}

/** Legacy helper (v1.5 callers): every active prize (v1.8: without any chance of winning). */
async function listPrizes() {
  const prizes = await R.loadPrizes(prisma, 'LUCKY');
  return prizes.map((p) => R.publicPrize(p));
}

/**
 * POST /api/wheel/spin. Uses, in this order: an ad extra spin (when asked), a play of the period, an admin
 * participation. The prize is drawn and delivered inside the same transaction; `requestId` replays a stored result.
 */
async function spin(userId, { requestId, useExtraSpin = false, features = null }, nowMs = Date.now()) {
  if (!REQUEST_ID_RE.test(String(requestId || ''))) throw new AppError('requestId مطلوب (8-64 حرفاً).', 400, 'REQUEST_ID_REQUIRED');
  const cfg = await getConfig();
  const now = new Date(nowMs);

  const buildReplay = async (rec) => {
    if (rec.userId !== userId) throw new AppError('requestId مستخدم من حساب آخر.', 409, 'REQUEST_ID_CONFLICT');
    const [prize, user, usage, reward] = await Promise.all([
      prisma.wheelPrize.findUnique({ where: { id: rec.prizeId } }), prisma.user.findUnique({ where: { id: userId } }), getOrCreateDailyUsage(userId),
      rec.rewardId ? prisma.wheelReward.findUnique({ where: { id: rec.rewardId } }) : null,
    ]);
    return {
      success: true, replayed: true, prize: R.publicPrize(prize), reward: reward ? R.rewardView(reward) : null,
      points: String(rec.points), balance: String(user.points), isExtraSpin: rec.isExtraSpin, source: rec.source || (rec.isExtraSpin ? 'EXTRA' : 'DAILY'),
      confetti: Number(rec.points) >= cfg.confettiThreshold || !!(reward && reward.prizeType !== 'POINTS' && reward.prizeType !== 'BONUS_POINTS'),
      status: await userStatus(prisma, userId, cfg, nowMs, usage), vip: await vipStatus(user),
    };
  };

  const prior = await prisma.spinLog.findUnique({ where: { requestId } });
  if (prior) return buildReplay(prior);

  const state = wheelState(cfg, nowMs);
  if (state === 'DISABLED') throw new AppError('عجلة الحظ متوقفة حالياً.', 403, 'WHEEL_DISABLED');
  if (state === 'NOT_STARTED') throw new AppError('لم تبدأ فعالية العجلة بعد.', 403, 'WHEEL_NOT_STARTED').withData({ startsAt: cfg.startsAt });
  if (state === 'ENDED') throw new AppError('انتهت فعالية العجلة.', 403, 'WHEEL_ENDED').withData({ endsAt: cfg.endsAt });

  const prizes = await R.loadPrizes(prisma, 'LUCKY');
  const { pool, isVip } = await R.availableFor(prisma, 'LUCKY', userId, prizes, nowMs);
  if (!pool.length) throw new AppError('لا توجد جوائز متاحة في العجلة حالياً.', 503, 'NO_PRIZES');
  R.assertClientCanSpin(pool, features);
  const settings = await getSettings();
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
      let source;
      let credit = null;
      if (useExtraSpin) {
        const available = Number(daily.wheelExtraSpinsEarned || 0) - Number(daily.wheelExtraSpinsUsed || 0);
        if (available <= 0) throw new AppError('لا توجد تدويرات إضافية متاحة حالياً.', 429, 'NO_EXTRA_SPINS');
        source = 'EXTRA';
      } else {
        const st = await userStatus(tx, userId, cfg, nowMs, daily);
        if (st.playsRemaining > 0) source = 'DAILY';
        else {
          credit = await R.useCreditInTx(tx, userId, 'LUCKY', now);
          if (!credit) throw new AppError('لقد استخدمت جميع تدويراتك المسموحة.', 429, 'DAILY_SPIN_LIMIT').withData({ nextAvailableAt: st.nextAvailableAt });
          source = 'CREDIT';
        }
      }

      const chosen = await R.drawInTx(tx, 'LUCKY', pool, nowMs, userId, isVip);
      if (!chosen) throw new AppError('لا توجد جوائز متاحة في العجلة حالياً.', 503, 'NO_PRIZES');
      const spinId = crypto.randomUUID();
      const reward = await R.deliverInTx(tx, { wheel: 'LUCKY', userId, prize: chosen, spinId, settings, now });
      const credited = reward && (reward.prizeType === 'POINTS' || reward.prizeType === 'BONUS_POINTS' || reward.status === 'CONVERTED') ? BigInt(reward.points || 0) : 0n;
      const rec = await tx.spinLog.create({
        data: {
          id: spinId, userId, prizeId: chosen.id, points: credited, isExtraSpin: source === 'EXTRA', requestId,
          prizeType: E.prizeType(chosen), prizeLabel: chosen.label, rewardId: reward ? reward.id : null, source, creditId: credit ? credit.id : null,
          drawAudit: chosen._draw || undefined,
        },
      });
      await tx.dailyUsage.update({
        where: { userId_dayKey: { userId, dayKey: usage0.dayKey } },
        data: {
          wheelDailySpinsUsed: source === 'DAILY' ? { increment: 1 } : undefined,
          wheelExtraSpinsUsed: source === 'EXTRA' ? { increment: 1 } : undefined,
          wheelPointsWon: { increment: credited },
        },
      });
      const user = await tx.user.findUnique({ where: { id: userId } });
      return { rec, user, reward, chosen };
    }, { timeout: 20000, maxWait: 10000 });
  } catch (e) {
    if (e && e.code === 'P2002') {
      const again = await prisma.spinLog.findUnique({ where: { requestId } });
      if (again) return buildReplay(again);
    }
    throw e;
  }
  if (out.dup) return buildReplay(out.dup);
  // v1.8: every prize is notified (points too), like the referral wheel
  if (out.reward) await R.notifyReward(out.reward);

  const usage = await getOrCreateDailyUsage(userId);
  const credited = BigInt(out.rec.points);
  return {
    success: true, replayed: false, prize: R.publicPrize(out.chosen), reward: out.reward ? R.rewardView(out.reward) : null,
    points: String(credited), balance: String(out.user.points), isExtraSpin: out.rec.isExtraSpin, source: out.rec.source,
    confetti: Number(credited) >= cfg.confettiThreshold || !!(out.reward && out.reward.prizeType !== 'POINTS' && out.reward.prizeType !== 'BONUS_POINTS'),
    status: await userStatus(prisma, userId, cfg, nowMs, usage), vip: await vipStatus(out.user),
  };
}

async function vipStatus(user) {
  try { return await vipService.statusFor(user); } catch (_) { return null; }
}

module.exports = { CONFIG_KEY, normalizeLuckyConfig, getConfig, saveConfig, wheelState, periodUsage, userStatus, listPrizes, prizesFor, spin };
