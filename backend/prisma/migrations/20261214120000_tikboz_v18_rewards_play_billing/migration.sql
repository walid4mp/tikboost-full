-- TIKBOZ v1.8: draw audit, VIP subscription source + Google Play state, Play-only offers, temporary points,
-- payment settings reduced to Google Play Billing. Additive only: no user, purchase or subscription row is deleted.

-- 1) draw audit on both wheels (the spin tables stay append-only: the trigger allows INSERT)
ALTER TABLE "SpinLog" ADD COLUMN IF NOT EXISTS "drawAudit" JSONB;
ALTER TABLE "ReferralSpin" ADD COLUMN IF NOT EXISTS "drawAudit" JSONB;

-- 2) VIP: source of every subscription + Google Play state
ALTER TABLE "VipSubscription" ADD COLUMN IF NOT EXISTS "source" TEXT;
ALTER TABLE "VipSubscription" ADD COLUMN IF NOT EXISTS "productId" TEXT;
ALTER TABLE "VipSubscription" ADD COLUMN IF NOT EXISTS "orderId" TEXT;
ALTER TABLE "VipSubscription" ADD COLUMN IF NOT EXISTS "storeState" TEXT;
ALTER TABLE "VipSubscription" ADD COLUMN IF NOT EXISTS "autoRenewing" BOOLEAN;
ALTER TABLE "VipSubscription" ADD COLUMN IF NOT EXISTS "linkedTokenHash" TEXT;
ALTER TABLE "VipSubscription" ADD COLUMN IF NOT EXISTS "lastSyncedAt" TIMESTAMP(3);
ALTER TABLE "VipSubscription" ADD COLUMN IF NOT EXISTS "revokedAt" TIMESTAMP(3);
CREATE INDEX IF NOT EXISTS "VipSubscription_source_status_idx" ON "VipSubscription"("source", "status");

-- backfill the source of existing rows (history kept as it is)
UPDATE "VipSubscription" SET "source" = CASE
    WHEN "method" = 'google_play' OR "kind" = 'PLAY' THEN 'PLAY'
    WHEN "method" = 'wheel' OR "kind" LIKE 'WHEEL%' THEN 'LUCKY_WHEEL'
    WHEN "kind" IN ('ADMIN_GRANT', 'GIFT', 'EXTENSION', 'RENEWAL') THEN 'ADMIN'
    WHEN "kind" = 'LEGACY' OR "method" = 'legacy' THEN 'LEGACY'
    ELSE 'LEGACY_MANUAL'
  END
WHERE "source" IS NULL;
-- wheel subscriptions won on the referral wheel (the reward row knows the wheel)
UPDATE "VipSubscription" v SET "source" = 'REFERRAL_WHEEL'
FROM "WheelReward" r
WHERE r."vipSubscriptionId" = v."id" AND r."wheel" = 'REFERRAL' AND v."source" = 'LUCKY_WHEEL';
UPDATE "VipSubscription" v SET "source" = 'ADMIN'
FROM "WheelReward" r
WHERE r."vipSubscriptionId" = v."id" AND r."wheel" = 'ADMIN' AND v."source" = 'LUCKY_WHEEL';

-- one VipSubscription row per Google Play purchase token (the reference is the SHA-256 of the token)
-- (created only when the existing data has no duplicate token; otherwise the server-side lock keeps protecting it)
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM "VipSubscription" WHERE "method" = 'google_play' AND "reference" IS NOT NULL
    GROUP BY "reference" HAVING COUNT(*) > 1
  ) THEN
    CREATE UNIQUE INDEX IF NOT EXISTS "VipSubscription_play_token_key" ON "VipSubscription"("reference")
      WHERE "method" = 'google_play' AND "reference" IS NOT NULL;
  ELSE
    RAISE NOTICE 'VipSubscription: duplicate Google Play tokens found, unique index not created';
  END IF;
END $$;

-- 3) offers: Google Play product
ALTER TABLE "Offer" ADD COLUMN IF NOT EXISTS "playProductId" TEXT;

-- 4) temporary points
CREATE TABLE IF NOT EXISTS "PointLot" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "amount" BIGINT NOT NULL,
  "remaining" BIGINT NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  "sourceLogId" TEXT NOT NULL,
  "expiredLogId" TEXT,
  "actorId" TEXT,
  "reason" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "PointLot_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "PointLot_amounts_check" CHECK ("amount" > 0 AND "remaining" >= 0 AND "remaining" <= "amount")
);
CREATE UNIQUE INDEX IF NOT EXISTS "PointLot_sourceLogId_key" ON "PointLot"("sourceLogId");
CREATE INDEX IF NOT EXISTS "PointLot_userId_status_expiresAt_idx" ON "PointLot"("userId", "status", "expiresAt");
CREATE INDEX IF NOT EXISTS "PointLot_status_expiresAt_idx" ON "PointLot"("status", "expiresAt");
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'PointLot_userId_fkey') THEN
    ALTER TABLE "PointLot" ADD CONSTRAINT "PointLot_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- 5) payments: Google Play Billing is the only payment method. The old manual / PayPal method settings (wallet
--    addresses, account names, instructions) are removed from the settings JSON. Purchases, receipts and VIP rows that
--    were made with them stay untouched (history).
UPDATE "AppSetting"
SET "valueJson" = jsonb_set(
      "valueJson"::jsonb,
      '{payments}',
      '{"provider":"google_play","playBillingOnly":true,"methodsSeeded":true,"methods":[{"key":"google_play","label":"Google Play","enabled":true,"type":"google_play","currency":"USD","icon":"▶️","logoKey":"google_play","sortOrder":0}]}'::jsonb,
      true),
    "updatedAt" = CURRENT_TIMESTAMP
WHERE "key" = 'system_config';
