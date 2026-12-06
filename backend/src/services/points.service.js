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

module.exports = { adjustPoints };
