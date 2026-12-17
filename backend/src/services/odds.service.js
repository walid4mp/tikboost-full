/**
 * TIKBOZ v1.10 — published odds (Google Play "Real-Money Gambling, Games and Contests" / Payments: a chance-based
 * reward must disclose its odds or its selection method before the user takes part).
 *
 * The numbers come from exactly the data the draw uses (the active prizes and their weights, the same availability
 * rules as R.availableFor / E.prizeUnavailableReason) and the same formula as the draw (weight / total weight of the
 * prizes available to that user). Nothing here can change a draw: it only reads.
 *
 *   publicOdds()      — for everyone (no login): one table per group (standard users, VIP subscribers) for both
 *                       wheels + the daily chest, and the selection method in plain words.
 *   personalOdds(uid) — the EXACT odds of this user right now (VIP state, per-user limits, targeted prizes included).
 */
const prisma = require('../config/db');
const E = require('./wheelEngine');
const R = require('./wheelRewards.service');
const { getSettings } = require('./appSettings.service');

const WHEELS = ['LUCKY', 'REFERRAL'];

const METHOD = {
  ar: [
    'تُحدَّد الجائزة على خادم TIKBOZ فقط بسحب عشوائي آمن (crypto.randomInt) مرجَّح بالنسب المعروضة هنا، ولا يستطيع التطبيق أو المستخدم التأثير فيه.',
    'نسبة كل جائزة = وزنها ÷ مجموع أوزان الجوائز المتاحة لك لحظة الدوران. عند نفاد جائزة محدودة الكمية تخرج من السحب وتتوزع نسبتها على الباقي بالتناسب.',
    'بعض الجوائز مخصّصة لأعضاء VIP أو لغيرهم، لذلك يوجد جدولان. عضوية VIP لا تمنح محاولات دوران ولا ترفع نسبة أي جائزة موجودة؛ كل ما تغيّره هو قائمة الجوائز المتاحة.',
    'لا يمكن شراء محاولات الدوران. المحاولات تأتي من: المحاولة اليومية المجانية، مشاهدة إعلان مكافأة، الصندوق اليومي، دعوة الأصدقاء (عجلة الإحالات)، أو منحة من فريق TIKBOZ.',
    'كل الجوائز مزايا داخل التطبيق فقط (نقاط، أيام VIP مجانية، مزايا داخلية). لا توجد جوائز نقدية ولا يمكن تحويل النقاط إلى مال أو سحبها. التطبيق مجاني ولا توجد فيه أي مشتريات.',
    'تُسجَّل كل نتيجة في سجل غير قابل للتعديل مع بيانات السحب، ويمكن مراجعتها.',
  ],
  en: [
    'The prize is decided only on the TIKBOZ server by a secure random draw (crypto.randomInt) weighted by the odds shown here; neither the app nor the user can influence it.',
    'Chance of a prize = its weight ÷ the total weight of the prizes available to you when you spin. When a limited prize runs out it leaves the draw and its share is spread proportionally over the others.',
    'Some prizes are only for VIP members or only for non-members, so there are two tables. VIP membership gives no spins and does not raise the chance of any existing prize; it only changes which prizes are available.',
    'Spins cannot be bought. Spins come from the free daily spin, watching a rewarded ad, the daily chest, inviting friends (referral wheel) or a grant from the TIKBOZ team.',
    'All prizes are in-app benefits only (points, free VIP days, in-app perks). There are no cash prizes and points cannot be converted to money or withdrawn. The app is free and has no purchases.',
    'Every result is stored in a log that cannot be edited, together with the draw data, so it can be checked.',
  ],
};

function limits(p) {
  return {
    stockLeft: p.stockTotal == null ? null : Math.max(0, Number(p.stockTotal) - Number(p.stockUsed || 0)),
    maxWinners: p.maxWinners == null ? null : Number(p.maxWinners),
    maxWinsPerUser: p.maxWinsPerUser == null ? null : Number(p.maxWinsPerUser),
    endsAt: p.endsAt ? new Date(p.endsAt).toISOString() : null,
  };
}

/** Pure: the odds table of a pool (same formula as the draw). Rows sorted by chance, highest first. */
function table(pool) {
  const pct = E.chancePcts(pool);
  return pool.map((p, i) => ({
    id: p.id, label: p.label, type: E.prizeType(p), typeLabel: R.TYPE_AR[E.prizeType(p)], audience: p.audience || 'ALL',
    chancePct: pct[i], ...limits(p),
  })).filter((r) => r.chancePct > 0).sort((a, b) => b.chancePct - a.chancePct);
}

/**
 * Pure: public tables of one wheel. A user's real pool also depends on per-user limits and targeted prizes; those are
 * in personalOdds. Prizes for SELECTED users are never listed publicly (only counted).
 */
function groupsFor(prizes, nowMs) {
  const pool = (isVip) => prizes.filter((p) => E.prizeUnavailableReason(p, { nowMs, isVip, userId: null, userWins: 0, userIsWinner: false }) === null);
  const standard = table(pool(false));
  const vip = table(pool(true));
  const sig = (t) => JSON.stringify(t.map((r) => [r.id, r.chancePct]));
  return {
    standard, vip, vipDiffers: sig(standard) !== sig(vip),
    targetedPrizes: prizes.filter((p) => p.isActive !== false && !p.deletedAt && p.audience === 'SELECTED' && E.positiveWeight(p) > 0).length,
  };
}

/** Pure: the daily chest (weights of the enabled rewards, same chooser as the chest). */
function chestTable(chest) {
  const items = (chest && Array.isArray(chest.rewards) ? chest.rewards : []).filter((r) => r.enabled !== false && Number(r.weight) > 0);
  const pct = E.chancePcts(items);
  return {
    enabled: !!(chest && chest.enabled !== false) && items.length > 0,
    note: { ar: 'النقاط قد تزيد حسب مستواك في التطبيق (مضاعف المستوى)، والنسب لا تتغير.', en: 'Points may be increased by your in-app level multiplier; the odds do not change.' },
    rows: items.map((r, i) => ({
      type: r.type === 'extra_spin' ? 'EXTRA_SPIN' : 'POINTS',
      label: r.type === 'extra_spin' ? `${r.extraSpins || 1} محاولة دوران إضافية` : `${r.points} نقطة`,
      labelEn: r.type === 'extra_spin' ? `${r.extraSpins || 1} extra spin(s)` : `${r.points} points`,
      chancePct: pct[i],
    })).sort((a, b) => b.chancePct - a.chancePct),
  };
}

async function publicOdds(nowMs = Date.now()) {
  const [lucky, referral, settings] = await Promise.all([R.loadPrizes(prisma, 'LUCKY'), R.loadPrizes(prisma, 'REFERRAL'), getSettings()]);
  return {
    generatedAt: new Date(nowMs).toISOString(),
    method: METHOD,
    wheels: { LUCKY: groupsFor(lucky, nowMs), REFERRAL: groupsFor(referral, nowMs) },
    chest: chestTable(settings.chest),
    vipGivesSpins: false,
    spinsPurchasable: false,
    cashPrizes: false,
  };
}

async function personalOdds(userId, nowMs = Date.now()) {
  const out = await publicOdds(nowMs);
  const mine = {};
  for (const w of WHEELS) {
    // eslint-disable-next-line no-await-in-loop
    const prizes = await R.loadPrizes(prisma, w);
    // eslint-disable-next-line no-await-in-loop
    const { pool, isVip } = await R.availableFor(prisma, w, userId, prizes, nowMs);
    mine[w] = { isVip, rows: table(pool) };
  }
  return { ...out, mine };
}

module.exports = { publicOdds, personalOdds, groupsFor, chestTable, table, METHOD };
