/**
 * In-process scheduler (runs inside the API server, so it works even when nobody opens the app).
 * Every job is idempotent (unique constraints), therefore two overlapping instances cannot double-pay.
 *   - qualifies pending invites whose admin conditions are now met
 *   - opens referral-wheel rounds on schedule (creates the round once + broadcasts one notification)
 *   - settles the invite contest when its end time has passed (rank prizes paid once)
 *   - v1.6: marks finished VIP periods EXPIRED, resumes interrupted group grants
 */
const rw = require('./referralWheel.service');

let timer = null;
let running = false;

async function tick(now = Date.now()) {
  if (running) return;
  running = true;
  try {
    const { broadcast, notify } = require('./notifications.service');
    await rw.sweepPending();
    await rw.announceOpenRound(now, (title, body) => broadcast(title, body, 'info', { screen: 'referral-wheel' }));
    await rw.settleContest(now, (userId, title, body) => notify(userId, title, body, 'reward'));
    // v1.6: VIP history rows whose period is over become EXPIRED (perks already stop at vipProUntil)
    await require('./vip.service').sweepExpired(new Date(now));
    // v1.7: VIP discounts won on the wheels that were not used in time become EXPIRED
    await require('./wheelRewards.service').sweepExpiredRewards(new Date(now));
    // v1.9: Google Play subscriptions re-read near their end + refunds / chargebacks (every 30 min at most)
    await require('./googlePlay.service').sweep(new Date(now)).catch((e) => console.error('[scheduler] play sweep:', e.message));
    // v1.8: temporary points granted by an admin expire (unspent part only, with a ledger row)
    await require('./points.service').expirePointLots(new Date(now));
    // v1.6: resume group grants interrupted by a restart (idempotent per user)
    const prisma = require('../config/db');
    const stale = await prisma.pointBatch.findMany({ where: { status: 'RUNNING', updatedAt: { lt: new Date(now - 10 * 60 * 1000) } }, select: { id: true }, take: 3 });
    for (const b of stale) await require('./pointsAdmin.service').processBatch(b.id); // eslint-disable-line no-await-in-loop
  } catch (e) {
    console.error('[scheduler] tick failed:', e.message);
  } finally {
    running = false;
  }
}

function start(intervalMs = 60000) {
  if (timer) return;
  timer = setInterval(() => { tick().catch(() => {}); }, intervalMs);
  if (timer.unref) timer.unref();
  setTimeout(() => tick().catch(() => {}), 5000).unref?.();
  console.log(`[scheduler] started (every ${Math.round(intervalMs / 1000)}s)`);
}

function stop() { if (timer) clearInterval(timer); timer = null; }

module.exports = { start, stop, tick };
