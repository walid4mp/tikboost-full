/**
 * Payments (TIKBOZ v1.6): one place that moves a Purchase between statuses and credits / reverses points.
 *
 * Status meaning: PENDING (waiting), APPROVED (= Paid), FAILED, CANCELLED, REJECTED (admin refused a manual
 * transfer), REFUNDED. Points are added ONLY on the transition to APPROVED, inside the same transaction, with
 * the ledger key "purchase:<id>": two clicks, two webhooks or a retry can never credit twice.
 * providerRef ("<provider>:<id>") is UNIQUE in the database: the same provider payment cannot be used twice.
 */
const crypto = require('crypto');
const prisma = require('../config/db');
const env = require('../config/env');
const { AppError } = require('../utils/errors');
const { adjustPoints } = require('./points.service');

const FINAL = ['APPROVED', 'FAILED', 'CANCELLED', 'REFUNDED'];

/** PENDING (or REJECTED, when an admin changes his mind) -> APPROVED + points. Returns { purchase, credited }. */
async function approve(purchaseId, { providerRef = null, actor = null, note = null, allowFromRejected = false, client = null } = {}) {
  const run = async (tx) => {
    const from = allowFromRejected ? ['PENDING', 'REJECTED'] : ['PENDING'];
    const moved = await tx.purchase.updateMany({
      where: { id: purchaseId, status: { in: from } },
      data: { status: 'APPROVED', approvedAt: new Date(), approvedById: actor ? actor.id : null, ...(providerRef ? { providerRef } : {}) },
    });
    const row = await tx.purchase.findUnique({ where: { id: purchaseId } });
    if (!row) throw new AppError('طلب الشراء غير موجود', 404, 'PURCHASE_NOT_FOUND');
    if (moved.count !== 1) {
      if (row.status === 'APPROVED') return { purchase: row, credited: false, alreadyProcessed: true };
      throw new AppError(`لا يمكن اعتماد طلب حالته ${row.status}`, 409, 'PURCHASE_STATE');
    }
    await adjustPoints(row.userId, BigInt(row.pointsGiven), 'PURCHASE', {
      kind: 'PURCHASE', refType: 'Purchase', refId: row.id, idempotencyKey: `purchase:${row.id}`,
      actorId: actor ? actor.id : null, note: note || `Purchase ${row.method}`,
    }, tx);
    if (actor) await tx.adminLog.create({ data: { actorId: actor.id, action: 'PURCHASE_APPROVE', target: row.id, details: { userId: row.userId, points: String(row.pointsGiven), method: row.method }, ip: actor.lastIp || '' } });
    return { purchase: row, credited: true };
  };
  if (client) return run(client);
  try {
    return await prisma.$transaction(run);
  } catch (err) {
    if (err && err.code === 'P2002') throw new AppError('هذه العملية مستخدمة في طلب آخر', 409, 'PROVIDER_REF_USED');
    throw err;
  }
}

/** PENDING -> FAILED / CANCELLED / REJECTED (no points involved). */
async function close(purchaseId, status, { actor = null, reason = null } = {}) {
  if (!['FAILED', 'CANCELLED', 'REJECTED'].includes(status)) throw new AppError('حالة غير صالحة', 400, 'PURCHASE_BAD_STATUS');
  return prisma.$transaction(async (tx) => {
    const stamp = status === 'FAILED' ? { failedAt: new Date() } : status === 'CANCELLED' ? { cancelledAt: new Date() } : {};
    const row0 = await tx.purchase.findUnique({ where: { id: purchaseId } });
    if (!row0) throw new AppError('طلب الشراء غير موجود', 404, 'PURCHASE_NOT_FOUND');
    let notes = row0.notes;
    if (reason) { try { notes = JSON.stringify({ ...(row0.notes ? JSON.parse(row0.notes) : {}), reason: String(reason).slice(0, 300) }); } catch (_) { notes = JSON.stringify({ reason: String(reason).slice(0, 300) }); } }
    const moved = await tx.purchase.updateMany({ where: { id: purchaseId, status: 'PENDING' }, data: { status, notes, ...stamp } });
    if (moved.count !== 1) throw new AppError(`لا يمكن تغيير طلب حالته ${row0.status}`, 409, 'PURCHASE_STATE');
    if (actor) await tx.adminLog.create({ data: { actorId: actor.id, action: `PURCHASE_${status}`, target: purchaseId, details: { reason: reason || null }, ip: actor.lastIp || '' } });
    return tx.purchase.findUnique({ where: { id: purchaseId } });
  });
}

/**
 * APPROVED -> REFUNDED. Takes the purchased points back; when the user already spent part of them, only the
 * available balance is taken and the rest is recorded as refundShortfall (the balance never goes negative).
 */
async function refund(purchaseId, { actor = null, reason = null, source = 'admin' } = {}) {
  return prisma.$transaction(async (tx) => {
    const moved = await tx.purchase.updateMany({ where: { id: purchaseId, status: 'APPROVED' }, data: { status: 'REFUNDED', refundedAt: new Date() } });
    const row = await tx.purchase.findUnique({ where: { id: purchaseId } });
    if (!row) throw new AppError('طلب الشراء غير موجود', 404, 'PURCHASE_NOT_FOUND');
    if (moved.count !== 1) {
      if (row.status === 'REFUNDED') return { purchase: row, reversed: '0', shortfall: String(row.refundShortfall || 0n), alreadyProcessed: true };
      throw new AppError(`لا يمكن استرجاع طلب حالته ${row.status}`, 409, 'PURCHASE_STATE');
    }
    await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${row.userId} FOR UPDATE`;
    const user = await tx.user.findUnique({ where: { id: row.userId }, select: { points: true } });
    const want = BigInt(row.pointsGiven);
    const take = user ? (BigInt(user.points) < want ? BigInt(user.points) : want) : 0n;
    if (take > 0n) {
      await adjustPoints(row.userId, -take, 'REFUND', { kind: 'PURCHASE_REFUND', refType: 'Purchase', refId: row.id, idempotencyKey: `refund:${row.id}`, actorId: actor ? actor.id : null, note: `Refund (${source})${reason ? `: ${String(reason).slice(0, 200)}` : ''}` }, tx);
    }
    const shortfall = want - take;
    const updated = await tx.purchase.update({ where: { id: row.id }, data: { refundShortfall: shortfall } });
    if (actor) await tx.adminLog.create({ data: { actorId: actor.id, action: 'PURCHASE_REFUND', target: row.id, details: { userId: row.userId, reversed: take.toString(), shortfall: shortfall.toString(), reason: reason || null, source }, ip: actor.lastIp || '' } });
    return { purchase: updated, reversed: take.toString(), shortfall: shortfall.toString() };
  });
}

/* ------------------------------------------------------------------ webhook events (dedupe) */

/**
 * Records a provider notification once. Returns { event, duplicate }. A duplicate (same provider + event id)
 * is never processed again.
 */
async function recordEvent(provider, eventId, type, rawBody) {
  const payloadHash = crypto.createHash('sha256').update(rawBody || '').digest('hex');
  try {
    const event = await prisma.paymentEvent.create({ data: { provider, eventId: String(eventId).slice(0, 190), type: String(type || '').slice(0, 80), payloadHash } });
    return { event, duplicate: false };
  } catch (err) {
    if (err && err.code === 'P2002') {
      const event = await prisma.paymentEvent.findUnique({ where: { provider_eventId: { provider, eventId: String(eventId).slice(0, 190) } } });
      return { event, duplicate: true };
    }
    throw err;
  }
}

async function finishEvent(id, status, { purchaseId = null, error = null } = {}) {
  return prisma.paymentEvent.update({ where: { id }, data: { status, purchaseId, error: error ? String(error).slice(0, 300) : null, processedAt: new Date() } });
}

/* ------------------------------------------------------------------ PayPal webhook */

/**
 * PayPal signs every webhook; we ask PayPal to verify it (POST /v1/notifications/verify-webhook-signature)
 * with PAYPAL_WEBHOOK_ID. Without that id the webhook is refused (never trusted blindly).
 */
async function verifyPaypalSignature(headers, event) {
  const webhookId = env.PAYPAL_WEBHOOK_ID || process.env.PAYPAL_WEBHOOK_ID;
  if (!webhookId || !env.PAYPAL_CLIENT_ID || !env.PAYPAL_CLIENT_SECRET) return { ok: false, reason: 'NOT_CONFIGURED' };
  const h = (k) => headers[k] || headers[k.toLowerCase()] || '';
  const auth = Buffer.from(`${env.PAYPAL_CLIENT_ID}:${env.PAYPAL_CLIENT_SECRET}`).toString('base64');
  const tokenRes = await fetch(`${env.PAYPAL_BASE_URL}/v1/oauth2/token`, { method: 'POST', headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'grant_type=client_credentials', signal: AbortSignal.timeout(10000) });
  const tokenJson = await tokenRes.json().catch(() => ({}));
  if (!tokenRes.ok || !tokenJson.access_token) return { ok: false, reason: 'PAYPAL_AUTH_FAILED' };
  const res = await fetch(`${env.PAYPAL_BASE_URL}/v1/notifications/verify-webhook-signature`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${tokenJson.access_token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      auth_algo: h('paypal-auth-algo'), cert_url: h('paypal-cert-url'), transmission_id: h('paypal-transmission-id'),
      transmission_sig: h('paypal-transmission-sig'), transmission_time: h('paypal-transmission-time'), webhook_id: webhookId, webhook_event: event,
    }),
    signal: AbortSignal.timeout(10000),
  });
  const json = await res.json().catch(() => ({}));
  return { ok: res.ok && json.verification_status === 'SUCCESS', reason: json.verification_status || `HTTP_${res.status}` };
}

/** Handles one verified PayPal event. Amount, currency and our purchase id (custom_id) must all match. */
async function handlePaypalEvent(event) {
  const type = String(event.event_type || '');
  const resource = event.resource || {};
  const purchaseId = resource.custom_id || (resource.supplementary_data && resource.supplementary_data.related_ids && resource.custom_id) || null;
  if (!purchaseId) return { status: 'IGNORED', error: 'NO_CUSTOM_ID' };
  const purchase = await prisma.purchase.findUnique({ where: { id: String(purchaseId) } });
  if (!purchase || purchase.method !== 'paypal') return { status: 'IGNORED', purchaseId: null, error: 'PURCHASE_NOT_FOUND' };
  if (type === 'PAYMENT.CAPTURE.COMPLETED') {
    const amount = resource.amount || {};
    if (amount.currency_code !== purchase.currency || amount.value !== (purchase.priceCents / 100).toFixed(2)) {
      return { status: 'REJECTED', purchaseId: purchase.id, error: 'AMOUNT_MISMATCH' };
    }
    const r = await approve(purchase.id, { providerRef: `paypal:${resource.id}`, note: `PayPal webhook capture ${resource.id}` });
    return { status: 'PROCESSED', purchaseId: purchase.id, credited: r.credited };
  }
  if (type === 'PAYMENT.CAPTURE.DENIED' || type === 'PAYMENT.CAPTURE.DECLINED') {
    if (purchase.status === 'PENDING') await close(purchase.id, 'FAILED', { reason: type });
    return { status: 'PROCESSED', purchaseId: purchase.id };
  }
  if (type === 'PAYMENT.CAPTURE.REFUNDED' || type === 'PAYMENT.CAPTURE.REVERSED') {
    if (purchase.status === 'APPROVED') await refund(purchase.id, { reason: type, source: 'paypal' });
    return { status: 'PROCESSED', purchaseId: purchase.id };
  }
  return { status: 'IGNORED', purchaseId: purchase.id, error: `UNHANDLED_${type}` };
}

async function listTransactions({ status, method, q, from, to, page = 1, limit = 50 } = {}) {
  const where = {};
  if (status) where.status = String(status).toUpperCase();
  if (method) where.method = String(method);
  if (from || to) where.createdAt = { ...(from ? { gte: new Date(from) } : {}), ...(to ? { lte: new Date(to) } : {}) };
  const term = String(q || '').trim();
  if (term) where.OR = [{ id: term }, { reference: term }, { providerRef: { contains: term } }, { user: { email: { contains: term, mode: 'insensitive' } } }];
  const take = Math.min(Math.max(Number(limit) || 50, 1), 200);
  const skip = (Math.max(Number(page) || 1, 1) - 1) * take;
  const [rows, total] = await Promise.all([
    prisma.purchase.findMany({ where, orderBy: { createdAt: 'desc' }, take, skip, include: { user: { select: { id: true, name: true, email: true } }, package: { select: { id: true, name: true, slug: true } } } }),
    prisma.purchase.count({ where }),
  ]);
  return {
    total, page: Math.max(Number(page) || 1, 1), limit: take,
    items: rows.map((p) => {
      const { notes, ...rest } = p;
      let hasReceipt = false;
      try { hasReceipt = Boolean(notes && JSON.parse(notes).receiptImageData); } catch (_) { /* ignore */ }
      return { ...rest, pointsGiven: String(p.pointsGiven), refundShortfall: String(p.refundShortfall || 0n), price: (p.priceCents / 100).toFixed(2), hasReceipt, transactionId: p.reference || null, paid: p.status === 'APPROVED' };
    }),
  };
}

module.exports = { FINAL, approve, close, refund, recordEvent, finishEvent, verifyPaypalSignature, handlePaypalEvent, listTransactions };
