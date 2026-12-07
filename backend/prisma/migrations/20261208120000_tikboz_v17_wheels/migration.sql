-- TIKBOZ v1.7 — wheels: prize types (VIP days / VIP discount / VIP upgrade / custom / nothing), VIP offers,
-- stock & winner limits, rewards wallet, participations (spin credits), append-only spin results.
-- ADDITIVE ONLY: new nullable/defaulted columns, new tables, triggers. No row is deleted or rewritten.
-- Idempotent: safe to run several times (also applied at boot by src/scripts/self-heal-schema.js).

-- ---------------------------------------------------------------- prizes (both wheels)
ALTER TABLE "WheelPrize" ADD COLUMN IF NOT EXISTS "description" TEXT;
ALTER TABLE "WheelPrize" ADD COLUMN IF NOT EXISTS "imageUrl" TEXT;
ALTER TABLE "WheelPrize" ADD COLUMN IF NOT EXISTS "icon" TEXT;
ALTER TABLE "WheelPrize" ADD COLUMN IF NOT EXISTS "vipDays" INTEGER;
ALTER TABLE "WheelPrize" ADD COLUMN IF NOT EXISTS "vipPlanKey" TEXT;
ALTER TABLE "WheelPrize" ADD COLUMN IF NOT EXISTS "discountPct" INTEGER;
ALTER TABLE "WheelPrize" ADD COLUMN IF NOT EXISTS "rewardValidDays" INTEGER;
ALTER TABLE "WheelPrize" ADD COLUMN IF NOT EXISTS "existingVipPolicy" TEXT;
ALTER TABLE "WheelPrize" ADD COLUMN IF NOT EXISTS "fallbackPoints" BIGINT;
ALTER TABLE "WheelPrize" ADD COLUMN IF NOT EXISTS "stockTotal" INTEGER;
ALTER TABLE "WheelPrize" ADD COLUMN IF NOT EXISTS "stockUsed" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "WheelPrize" ADD COLUMN IF NOT EXISTS "maxWinners" INTEGER;
ALTER TABLE "WheelPrize" ADD COLUMN IF NOT EXISTS "winnersCount" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "WheelPrize" ADD COLUMN IF NOT EXISTS "maxWinsPerUser" INTEGER;
ALTER TABLE "WheelPrize" ADD COLUMN IF NOT EXISTS "startsAt" TIMESTAMP(3);
ALTER TABLE "WheelPrize" ADD COLUMN IF NOT EXISTS "endsAt" TIMESTAMP(3);
ALTER TABLE "WheelPrize" ADD COLUMN IF NOT EXISTS "audience" TEXT;
ALTER TABLE "WheelPrize" ADD COLUMN IF NOT EXISTS "targetUserIds" JSONB;
ALTER TABLE "WheelPrize" ADD COLUMN IF NOT EXISTS "isOffer" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "WheelPrize" ADD COLUMN IF NOT EXISTS "deletedAt" TIMESTAMP(3);
ALTER TABLE "WheelPrize" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "WheelPrize" ADD COLUMN IF NOT EXISTS "updatedAt" TIMESTAMP(3);

ALTER TABLE "ReferralWheelPrize" ADD COLUMN IF NOT EXISTS "description" TEXT;
ALTER TABLE "ReferralWheelPrize" ADD COLUMN IF NOT EXISTS "imageUrl" TEXT;
ALTER TABLE "ReferralWheelPrize" ADD COLUMN IF NOT EXISTS "icon" TEXT;
ALTER TABLE "ReferralWheelPrize" ADD COLUMN IF NOT EXISTS "vipDays" INTEGER;
ALTER TABLE "ReferralWheelPrize" ADD COLUMN IF NOT EXISTS "vipPlanKey" TEXT;
ALTER TABLE "ReferralWheelPrize" ADD COLUMN IF NOT EXISTS "discountPct" INTEGER;
ALTER TABLE "ReferralWheelPrize" ADD COLUMN IF NOT EXISTS "rewardValidDays" INTEGER;
ALTER TABLE "ReferralWheelPrize" ADD COLUMN IF NOT EXISTS "existingVipPolicy" TEXT;
ALTER TABLE "ReferralWheelPrize" ADD COLUMN IF NOT EXISTS "fallbackPoints" BIGINT;
ALTER TABLE "ReferralWheelPrize" ADD COLUMN IF NOT EXISTS "stockTotal" INTEGER;
ALTER TABLE "ReferralWheelPrize" ADD COLUMN IF NOT EXISTS "stockUsed" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "ReferralWheelPrize" ADD COLUMN IF NOT EXISTS "maxWinners" INTEGER;
ALTER TABLE "ReferralWheelPrize" ADD COLUMN IF NOT EXISTS "winnersCount" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "ReferralWheelPrize" ADD COLUMN IF NOT EXISTS "maxWinsPerUser" INTEGER;
ALTER TABLE "ReferralWheelPrize" ADD COLUMN IF NOT EXISTS "startsAt" TIMESTAMP(3);
ALTER TABLE "ReferralWheelPrize" ADD COLUMN IF NOT EXISTS "endsAt" TIMESTAMP(3);
ALTER TABLE "ReferralWheelPrize" ADD COLUMN IF NOT EXISTS "audience" TEXT;
ALTER TABLE "ReferralWheelPrize" ADD COLUMN IF NOT EXISTS "targetUserIds" JSONB;
ALTER TABLE "ReferralWheelPrize" ADD COLUMN IF NOT EXISTS "isOffer" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "ReferralWheelPrize" ADD COLUMN IF NOT EXISTS "deletedAt" TIMESTAMP(3);
ALTER TABLE "ReferralWheelPrize" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "ReferralWheelPrize" ADD COLUMN IF NOT EXISTS "updatedAt" TIMESTAMP(3);

-- ---------------------------------------------------------------- spin results (snapshot + reward link)
ALTER TABLE "SpinLog" ADD COLUMN IF NOT EXISTS "prizeType" TEXT;
ALTER TABLE "SpinLog" ADD COLUMN IF NOT EXISTS "prizeLabel" TEXT;
ALTER TABLE "SpinLog" ADD COLUMN IF NOT EXISTS "rewardId" TEXT;
ALTER TABLE "SpinLog" ADD COLUMN IF NOT EXISTS "source" TEXT;
ALTER TABLE "SpinLog" ADD COLUMN IF NOT EXISTS "creditId" TEXT;
ALTER TABLE "ReferralSpin" ADD COLUMN IF NOT EXISTS "prizeType" TEXT;
ALTER TABLE "ReferralSpin" ADD COLUMN IF NOT EXISTS "rewardId" TEXT;
ALTER TABLE "ReferralSpin" ADD COLUMN IF NOT EXISTS "creditId" TEXT;

-- ---------------------------------------------------------------- rewards wallet
CREATE TABLE IF NOT EXISTS "WheelReward" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "wheel" TEXT NOT NULL,
  "spinId" TEXT,
  "prizeId" TEXT,
  "prizeType" TEXT NOT NULL,
  "label" TEXT NOT NULL,
  "points" BIGINT NOT NULL DEFAULT 0,
  "vipDays" INTEGER,
  "vipPlanKey" TEXT,
  "discountPct" INTEGER,
  "giftText" TEXT,
  "status" TEXT NOT NULL,
  "policyApplied" TEXT,
  "vipSubscriptionId" TEXT,
  "vipUntilAfter" TIMESTAMP(3),
  "expiresAt" TIMESTAMP(3),
  "deliveredAt" TIMESTAMP(3),
  "usedAt" TIMESTAMP(3),
  "usedRef" TEXT,
  "source" TEXT NOT NULL DEFAULT 'SPIN',
  "correctsId" TEXT,
  "actorId" TEXT,
  "reason" TEXT,
  "isOffer" BOOLEAN NOT NULL DEFAULT false,
  "idempotencyKey" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "WheelReward_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "WheelReward_spinId_key" ON "WheelReward"("spinId");
CREATE UNIQUE INDEX IF NOT EXISTS "WheelReward_idempotencyKey_key" ON "WheelReward"("idempotencyKey");
CREATE INDEX IF NOT EXISTS "WheelReward_userId_createdAt_idx" ON "WheelReward"("userId", "createdAt");
CREATE INDEX IF NOT EXISTS "WheelReward_wheel_createdAt_idx" ON "WheelReward"("wheel", "createdAt");
CREATE INDEX IF NOT EXISTS "WheelReward_status_idx" ON "WheelReward"("status");
CREATE INDEX IF NOT EXISTS "WheelReward_prizeId_idx" ON "WheelReward"("prizeId");
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'WheelReward_userId_fkey') THEN
    ALTER TABLE "WheelReward" ADD CONSTRAINT "WheelReward_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- ---------------------------------------------------------------- participations (spin credits)
CREATE TABLE IF NOT EXISTS "WheelSpinCredit" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "wheel" TEXT NOT NULL,
  "quantity" INTEGER NOT NULL,
  "usedCount" INTEGER NOT NULL DEFAULT 0,
  "source" TEXT NOT NULL,
  "referralsUsed" INTEGER NOT NULL DEFAULT 0,
  "epoch" INTEGER,
  "cycle" INTEGER,
  "level" INTEGER,
  "expiresAt" TIMESTAMP(3),
  "actorId" TEXT,
  "reason" TEXT,
  "idempotencyKey" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "WheelSpinCredit_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "WheelSpinCredit_idempotencyKey_key" ON "WheelSpinCredit"("idempotencyKey");
CREATE INDEX IF NOT EXISTS "WheelSpinCredit_userId_wheel_createdAt_idx" ON "WheelSpinCredit"("userId", "wheel", "createdAt");
CREATE INDEX IF NOT EXISTS "WheelSpinCredit_source_createdAt_idx" ON "WheelSpinCredit"("source", "createdAt");
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'WheelSpinCredit_userId_fkey') THEN
    ALTER TABLE "WheelSpinCredit" ADD CONSTRAINT "WheelSpinCredit_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
-- a participation can never be used more times than it was granted
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'WheelSpinCredit_usage_check') THEN
    ALTER TABLE "WheelSpinCredit" ADD CONSTRAINT "WheelSpinCredit_usage_check" CHECK ("usedCount" >= 0 AND "usedCount" <= "quantity");
  END IF;
END $$;
-- stock and winner counters can never pass their limits
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'WheelPrize_limits_check') THEN
    ALTER TABLE "WheelPrize" ADD CONSTRAINT "WheelPrize_limits_check" CHECK (("stockTotal" IS NULL OR "stockUsed" <= "stockTotal") AND ("maxWinners" IS NULL OR "winnersCount" <= "maxWinners")) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ReferralWheelPrize_limits_check') THEN
    ALTER TABLE "ReferralWheelPrize" ADD CONSTRAINT "ReferralWheelPrize_limits_check" CHECK (("stockTotal" IS NULL OR "stockUsed" <= "stockTotal") AND ("maxWinners" IS NULL OR "winnersCount" <= "maxWinners")) NOT VALID;
  END IF;
END $$;

-- ---------------------------------------------------------------- spin results are append-only (v1.6 function)
-- A result can only be corrected through a recorded correction (WheelReward + AdminLog), never by editing the spin.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'tikboz_append_only') THEN
    IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'SpinLog_append_only') THEN
      CREATE TRIGGER "SpinLog_append_only" BEFORE UPDATE OR DELETE ON "SpinLog" FOR EACH ROW EXECUTE FUNCTION tikboz_append_only('userId');
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'ReferralSpin_append_only') THEN
      CREATE TRIGGER "ReferralSpin_append_only" BEFORE UPDATE OR DELETE ON "ReferralSpin" FOR EACH ROW EXECUTE FUNCTION tikboz_append_only('userId');
    END IF;
  END IF;
END $$;
