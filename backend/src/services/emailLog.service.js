/**
 * E-mail delivery log (TIKBOZ v1.6). One row per attempt. Never stores the code, the body or the full address:
 * only a masked address (wa***@g***.com), a SHA-256 of the address (to group attempts), the provider status
 * and, on failure, a machine code + a short provider message (addresses replaced by <address>).
 */
const prisma = require('../config/db');

const STATUSES = ['SENT', 'FAILED', 'SKIPPED'];
const PURPOSES = ['VERIFY_EMAIL', 'PASSWORD_RESET', 'DELETE_ACCOUNT', 'TEST'];

async function record(entry) {
  const data = {
    userId: entry.userId || null,
    purpose: PURPOSES.includes(entry.purpose) ? entry.purpose : 'TEST',
    toMasked: String(entry.toMasked || '').slice(0, 120),
    toHash: String(entry.toHash || '').slice(0, 64),
    provider: String(entry.provider || 'unset').slice(0, 40),
    status: STATUSES.includes(entry.status) ? entry.status : 'FAILED',
    providerMessageId: entry.providerMessageId ? String(entry.providerMessageId).slice(0, 200) : null,
    errorCode: entry.errorCode ? String(entry.errorCode).slice(0, 60) : null,
    errorMessage: entry.errorMessage ? String(entry.errorMessage).slice(0, 300) : null,
    refType: entry.refType ? String(entry.refType).slice(0, 60) : null,
    refId: entry.refId ? String(entry.refId).slice(0, 80) : null,
  };
  return prisma.emailLog.create({ data });
}

/** Latest attempt for a reference (e.g. a PasswordResetToken), used by the admin reset-requests screen. */
async function latestFor(refType, refIds) {
  if (!refIds.length) return new Map();
  const rows = await prisma.emailLog.findMany({ where: { refType, refId: { in: refIds } }, orderBy: { createdAt: 'desc' } });
  const map = new Map();
  for (const r of rows) if (!map.has(r.refId)) map.set(r.refId, r);
  return map;
}

async function list({ status, purpose, page = 1, limit = 50 } = {}) {
  const where = {};
  if (STATUSES.includes(status)) where.status = status;
  if (PURPOSES.includes(purpose)) where.purpose = purpose;
  const take = Math.min(Math.max(Number(limit) || 50, 1), 200);
  const skip = (Math.max(Number(page) || 1, 1) - 1) * take;
  const [items, total] = await Promise.all([
    prisma.emailLog.findMany({ where, orderBy: { createdAt: 'desc' }, take, skip }),
    prisma.emailLog.count({ where }),
  ]);
  const since = new Date(Date.now() - 24 * 3600 * 1000);
  const [sent24, failed24, skipped24] = await Promise.all(
    STATUSES.map((s) => prisma.emailLog.count({ where: { status: s, createdAt: { gte: since } } })),
  );
  return { items, total, page: Math.max(Number(page) || 1, 1), limit: take, last24h: { sent: sent24, failed: failed24, skipped: skipped24 } };
}

module.exports = { record, latestFor, list, STATUSES, PURPOSES };
