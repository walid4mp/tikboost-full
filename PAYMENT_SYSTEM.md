# TIKBOZ payment system (v1.8)

**Google Play Billing is the only payment method** (Android). It covers points packages, offers and VIP subscriptions.
Setup and launch checklist: `GOOGLE_PLAY_BILLING_SETUP_AR.md`.

## Removed in v1.8
These have no UI, no settings and no endpoint left: manual transfer with receipt, PayPal, Binance Pay, RedotPay,
BaridiMob and USDT TRC20. Old app versions get `410 PAYMENT_METHOD_REMOVED` from these routes:
- `POST /api/packages/buy`, `/api/packages/paypal/*`
- `POST /api/vip/subscribe`
- `POST /api/offers/:id/buy`
- `POST /api/payments/paypal/webhook`

Past transactions are kept untouched. Old `PENDING` manual requests can still be approved or rejected by an admin.

## Endpoints
| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/api/billing/google-play/config` | user | product ids (`inapp`, `subs`), `billingAccountId` for `obfuscatedAccountId`, `configured` |
| POST | `/api/billing/google-play/verify` | user | `{productId, purchaseToken, type?, packageId?, offerId?, planKey?, discountRewardId?}` → 201 granted / 200 already processed / 202 pending |
| POST | `/api/billing/google-play/restore` | user | `{purchases:[{productId, purchaseToken, type?}]}` |
| POST | `/api/billing/google-play/rtdn` | Pub/Sub (OIDC or `?token=`) | real-time developer notifications |
| POST | `/api/packages/google-play/verify`, `/api/vip/google-play/verify` | user | aliases kept for v1.5–v1.7 app builds |

## Guarantees (tested in `backend/test/v18-billing.postgres.integration.test.js`)
- Nothing is granted until the purchase is verified with the Google Play Developer API.
- The purchase token is stored as a SHA-256 hash, unique per purchase, so it is never granted twice.
- A purchase bound to another TIKBOZ account is refused.
- Consumables are consumed and subscriptions are acknowledged only after the grant.
- RTDN handles renewals, cancellation, on-hold, pause, recovery, expiry, refunds and revocations.
- `User.vipProUntil` is recomputed from the subscription rows. Free VIP days (wheels, admin) are stored apart, with
  their `source`, and survive renewals and refunds of the paid subscription.
- Purchased points are logged as `PURCHASE` in the append-only points ledger, apart from free rewards.
