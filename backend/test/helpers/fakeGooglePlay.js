/**
 * TEST DOUBLE — a FAKE Google Play Developer API (Android Publisher v3) for automated tests.
 *
 * It is NOT Google Play: CI has no Play Console, no service account and no real purchase. It only lets the tests
 * drive the server's real verification / grant / RTDN code with the responses Google documents (purchases.products,
 * purchases.subscriptionsv2, voidedpurchases). A real end-to-end purchase still has to be tested on a device with
 * a license tester (see the report).
 */
const { billingAccountId } = require('../../src/services/googlePlay.service');

const DAY = 86400000;

function fakeGooglePlay() {
  const products = new Map();
  const subs = new Map();
  const voided = [];
  const calls = [];
  let order = 0;
  const api = {
    calls,
    async getProduct(productId, token) {
      calls.push(['getProduct', productId, token]);
      const p = products.get(token);
      return p && p.productId === productId ? { ...p } : null;
    },
    async consumeProduct(productId, token) {
      calls.push(['consumeProduct', productId, token]);
      const p = products.get(token);
      if (!p) throw new Error('not found');
      p.consumptionState = 1; p.acknowledgementState = 1;
      return {};
    },
    async acknowledgeProduct(productId, token) {
      calls.push(['acknowledgeProduct', productId, token]);
      const p = products.get(token); if (p) p.acknowledgementState = 1;
      return {};
    },
    async getSubscription(token) {
      calls.push(['getSubscription', token]);
      const s = subs.get(token);
      return s ? JSON.parse(JSON.stringify(s)) : null;
    },
    async acknowledgeSubscription(productId, token) {
      calls.push(['acknowledgeSubscription', productId, token]);
      const s = subs.get(token); if (s) s.acknowledgementState = 'ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED';
      return {};
    },
    async listVoided() { calls.push(['listVoided']); return voided.slice(); },
  };
  return {
    api,
    /** A completed one-time purchase of `productId` made by `userId` (obfuscatedAccountId set like the app does). */
    buyProduct(productId, userId, { token = `ptok-${Math.random().toString(36).slice(2)}${Date.now()}`, state = 0, test = true, bindAccount = true, accountId } = {}) {
      order += 1;
      products.set(token, {
        kind: 'androidpublisher#productPurchase', productId, purchaseState: state, consumptionState: 0, acknowledgementState: 0,
        orderId: `GPA.0000-0000-0000-${String(order).padStart(5, '0')}`, purchaseType: test ? 0 : undefined,
        obfuscatedExternalAccountId: accountId !== undefined ? accountId : bindAccount && userId ? billingAccountId(userId) : undefined,
        purchaseTimeMillis: String(Date.now()),
      });
      return token;
    },
    product: (token) => products.get(token),
    /** An auto-renewing subscription (subscriptionsv2 shape). */
    subscribe(productId, userId, { token = `stok-${Math.random().toString(36).slice(2)}${Date.now()}`, days = 30, state = 'SUBSCRIPTION_STATE_ACTIVE', linkedPurchaseToken = null, start = new Date() } = {}) {
      order += 1;
      subs.set(token, {
        kind: 'androidpublisher#subscriptionPurchaseV2', startTime: start.toISOString(), subscriptionState: state,
        latestOrderId: `GPA.1111-1111-1111-${String(order).padStart(5, '0')}`, acknowledgementState: 'ACKNOWLEDGEMENT_STATE_PENDING',
        linkedPurchaseToken: linkedPurchaseToken || undefined, testPurchase: {},
        externalAccountIdentifiers: userId ? { obfuscatedExternalAccountId: billingAccountId(userId) } : undefined,
        lineItems: [{ productId, expiryTime: new Date(start.getTime() + days * DAY).toISOString(), autoRenewingPlan: { autoRenewEnabled: true } }],
      });
      return token;
    },
    sub: (token) => subs.get(token),
    /** What Google reports after a renewal / cancel / hold / expiry. */
    setSub(token, { state, expiry, autoRenew } = {}) {
      const s = subs.get(token);
      if (state) s.subscriptionState = state;
      if (expiry) s.lineItems[0].expiryTime = new Date(expiry).toISOString();
      if (autoRenew !== undefined) s.lineItems[0].autoRenewingPlan = { autoRenewEnabled: autoRenew };
    },
    void(token, productType) { voided.push({ purchaseToken: token, productType, voidedTimeMillis: String(Date.now()), voidedReason: 1, voidedSource: 0 }); },
  };
}

/** Pub/Sub push body for an RTDN payload. */
function pushBody(notification, messageId = `m-${Math.random().toString(36).slice(2)}`) {
  return { message: { data: Buffer.from(JSON.stringify({ version: '1.0', eventTimeMillis: String(Date.now()), ...notification })).toString('base64'), messageId, publishTime: new Date().toISOString() }, subscription: 'projects/p/subscriptions/s' };
}

module.exports = { fakeGooglePlay, pushBody, DAY };
