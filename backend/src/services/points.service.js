const prisma = require('../config/db');

/**
 * Point adjustment with ledger write (TIKBOZ v1.6).
 *
 * - ATOMIC: the balance is changed with a single conditional UPDATE (points = points + delta, and for a
 *   deduction only WHERE points >= amount). Two concurrent requests can never overwrite each other and a
 *   balance can never become negative (the v1.5 read-modify-write could lose updates under load).
 * - LEDGER: every change writes one PointLog row with the balance before/after, the acting admin (actorId),
 *   a finer kind (ADMIN_GIFT, VIP_REWARD, BULK_GRANT, ...) and an optional idempotency key. PointLog is
 *   append-only in the database (trigger): nobody can edit or delete a ledger row through the app.
 * - IDEMPOTENT: when extra.idempotencyKey is given, a retried request returns the first result instead of
 *   paying again (the key is UNIQUE in the database, so even a race cannot pay twice).
 *
 * delta: positive (grant/earn) or negative (spend/deduct). Accepts an outer transaction client.
 * Returns the updated user; `user._log` is the ledger row and `user._duplicate` is true for a replay.
 */
async function adjustPoints(userId, delta, reason, extra = {}, client = prisma) {
  const d = BigInt(delta);
  const run = async (tx) => {
    if (extra.idempotencyKey) {
      const prior = await tx.pointLog.findUnique({ where: { idempotencyKey: String(extra.idempotencyKey) } });
      if (prior) {
        if (prior.userId !== userId) throw new Error('IDEMPOTENCY_KEY_REUSED');
        const same = await tx.user.findUnique({ where: { id: userId } });
        if (!same) throw new Error('USER_NOT_FOUND');
        return Object.assign(same, { _log: prior, _duplicate: true });
      }
    }

    const data = { points: { increment: d } };
    if (d > 0n) data.totalEarned = { increment: d };
    if (d < 0n) data.totalSpent = { increment: -d };
    const where = d < 0n ? { id: userId, points: { gte: -d } } : { id: userId };
    const changed = await tx.user.updateMany({ where, data });
    if (changed.count !== 1) {
      const exists = await tx.user.findUnique({ where: { id: userId }, select: { id: true } });
      throw new Error(exists ? 'INSUFFICIENT_POINTS' : 'USER_NOT_FOUND');
    }

    // v1.8: spending uses temporary points first (the ones that expire soonest), so they are not lost
    if (d < 0n && extra.kind !== 'POINTS_EXPIRED' && tx.pointLot) await consumeLots(tx, userId, -d);

    const user = await tx.user.findUnique({ where: { id: userId } });
    const after = BigInt(user.points);
    const log = await tx.pointLog.create({
      data: {
        userId,
        delta: d,
        balanceAfter: after,
        balanceBefore: after - d,
        reason,
        refType: extra.refType || null,
        refId: extra.refId || null,
        note: extra.note ? String(extra.note).slice(0, 500) : null,
        actorId: extra.actorId || null,
        kind: extra.kind ? String(extra.kind).slice(0, 40) : null,
        idempotencyKey: extra.idempotencyKey ? String(extra.idempotencyKey).slice(0, 190) : null,
        batchId: extra.batchId || null,
      },
    });
    return Object.assign(user, { _log: log, _duplicate: false });
  };

  if (typeof client?.$transaction === 'function') {
    try {
      return await client.$transaction(run);
    } catch (err) {
      // Two identical requests raced: the loser hits the UNIQUE key. Answer like the winner (no double pay).
      if (extra.idempotencyKey && err && err.code === 'P2002') {
        const prior = await client.pointLog.findUnique({ where: { idempotencyKey: String(extra.idempotencyKey) } });
        const same = prior && prior.userId === userId ? await client.user.findUnique({ where: { id: userId } }) : null;
        if (same) return Object.assign(same, { _log: prior, _duplicate: true });
      }
      throw err;
    }
  }

  return run(client);
}

/** Takes `amount` out of the user's ACTIVE temporary lots, soonest expiry first. */
async function consumeLots(tx, userId, amount) {
  let left = BigInt(amount);
  const lots = await tx.pointLot.findMany({ where: { userId, status: 'ACTIVE' }, orderBy: { expiresAt: 'asc' } });
  for (const lot of lots) {
    if (left <= 0n) break;
    const rem = BigInt(lot.remaining);
    const take = rem < left ? rem : left;
    if (take <= 0n) continue;
    await tx.pointLot.update({ where: { id: lot.id }, data: { remaining: rem - take, ...(rem - take === 0n ? { status: 'USED' } : {}) } });
    left -= take;
  }
}

/**
 * v1.8: temporary points whose validity ended are taken back (only what is still unspent, never below 0) with a
 * POINTS_EXPIRED ledger row; the lot becomes EXPIRED. Idempotent (ledger key lot-expire:<id>).
 */
async function expirePointLots(now = new Date(), { limit = 500 } = {}) {
  const due = await prisma.pointLot.findMany({ where: { status: 'ACTIVE', expiresAt: { lte: now } }, orderBy: { expiresAt: 'asc' }, take: limit });
  let expired = 0;
  for (const lot of due) {
    const out = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${lot.userId} FOR UPDATE`;
      const cur = await tx.pointLot.findUnique({ where: { id: lot.id } });
      if (!cur || cur.status !== 'ACTIVE') return null;
      const user = await tx.user.findUnique({ where: { id: lot.userId }, select: { points: true } });
      const rem = BigInt(cur.remaining);
      const take = user ? (BigInt(user.points) < rem ? BigInt(user.points) : rem) : 0n;
      let logId = null;
      if (take > 0n) {
        const u = await adjustPoints(lot.userId, -take, 'ADMIN_DEDUCT', { kind: 'POINTS_EXPIRED', refType: 'PointLot', refId: lot.id, idempotencyKey: `lot-expire:${lot.id}`, note: 'Temporary points expired' }, tx);
        logId = u._log.id;
      }
      await tx.pointLot.update({ where: { id: lot.id }, data: { status: 'EXPIRED', remaining: 0n, expiredLogId: logId } });
      return { userId: lot.userId, take };
    });
    if (out) {
      expired += 1;
      if (out.take > 0n) {
        const { notify } = require('./notifications.service');
        await notify(out.userId, '⏳ انتهت صلاحية نقاط', `انتهت صلاحية ${out.take.toString()} نقطة مؤقتة لم تُستخدم.`, 'info', { event: 'POINTS_EXPIRED', lotId: lot.id }).catch(() => {});
      }
    }
  }
  return expired;
}

module.exports = { adjustPoints, consumeLots, expirePointLots };
