/**
 * In-process scheduler (runs inside the API server, so it works even when nobody opens the app).
 * Every job is idempotent (unique constraints), therefore two overlapping instances cannot double-pay.
 *   - qualifies pending invites whose admin conditions are now met
 *   - opens referral-wheel rounds on schedule (creates the round once + broadcasts one notification)
 *   - settles the invite contest when its end time has passed (rank prizes paid once)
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
