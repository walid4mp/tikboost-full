-- TIKBOZ v1.6 — admin control (points, referrals, VIP, payments, e-mail log, releases).
-- ADDITIVE ONLY: no table, column or row is dropped or rewritten. Safe to run on a live database.

-- ---------------------------------------------------------------- enums (new values only)
ALTER TYPE "PurchaseStatus" ADD VALUE IF NOT EXISTS 'FAILED';
ALTER TYPE "PurchaseStatus" ADD VALUE IF NOT EXISTS 'CANCELLED';
ALTER TYPE "VipSubscriptionStatus" ADD VALUE IF NOT EXISTS 'SUSPENDED';
ALTER TYPE "VipSubscriptionStatus" ADD VALUE IF NOT EXISTS 'CANCELLED';

-- ---------------------------------------------------------------- User
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "referralAdjustTotal" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "referralAdjustReward" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "vipPlanKey" TEXT;

-- ---------------------------------------------------------------- PointLog (ledger)
ALTER TABLE "PointLog" ADD COLUMN IF NOT EXISTS "actorId" TEXT;
ALTER TABLE "PointLog" ADD COLUMN IF NOT EXISTS "balanceBefore" BIGINT;
ALTER TABLE "PointLog" ADD COLUMN IF NOT EXISTS "kind" TEXT;
ALTER TABLE "PointLog" ADD COLUMN IF NOT EXISTS "idempotencyKey" TEXT;
ALTER TABLE "PointLog" ADD COLUMN IF NOT EXISTS "batchId" TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "PointLog_idempotencyKey_key" ON "PointLog"("idempotencyKey");
CREATE INDEX IF NOT EXISTS "PointLog_batchId_idx" ON "PointLog"("batchId");
CREATE INDEX IF NOT EXISTS "PointLog_kind_createdAt_idx" ON "PointLog"("kind", "createdAt");

-- ---------------------------------------------------------------- PointBatch
CREATE TABLE IF NOT EXISTS "PointBatch" (
    "id" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "audience" JSONB NOT NULL,
    "amount" BIGINT NOT NULL,
    "reason" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'BULK_GRANT',
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "totalUsers" INTEGER NOT NULL DEFAULT 0,
    "processedUsers" INTEGER NOT NULL DEFAULT 0,
    "grantedUsers" INTEGER NOT NULL DEFAULT 0,
    "skippedUsers" INTEGER NOT NULL DEFAULT 0,
    "totalPoints" BIGINT NOT NULL DEFAULT 0,
    "createdById" TEXT NOT NULL,
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "finishedAt" TIMESTAMP(3),
    CONSTRAINT "PointBatch_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "PointBatch_idempotencyKey_key" ON "PointBatch"("idempotencyKey");
CREATE INDEX IF NOT EXISTS "PointBatch_status_createdAt_idx" ON "PointBatch"("status", "createdAt");

-- ---------------------------------------------------------------- PointPackage (offers)
ALTER TABLE "PointPackage" ADD COLUMN IF NOT EXISTS "description" TEXT;
ALTER TABLE "PointPackage" ADD COLUMN IF NOT EXISTS "badge" TEXT;
ALTER TABLE "PointPackage" ADD COLUMN IF NOT EXISTS "discountPct" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "PointPackage" ADD COLUMN IF NOT EXISTS "offerStartsAt" TIMESTAMP(3);
ALTER TABLE "PointPackage" ADD COLUMN IF NOT EXISTS "offerEndsAt" TIMESTAMP(3);

-- ---------------------------------------------------------------- Purchase
ALTER TABLE "Purchase" ADD COLUMN IF NOT EXISTS "providerRef" TEXT;
ALTER TABLE "Purchase" ADD COLUMN IF NOT EXISTS "failedAt" TIMESTAMP(3);
ALTER TABLE "Purchase" ADD COLUMN IF NOT EXISTS "cancelledAt" TIMESTAMP(3);
ALTER TABLE "Purchase" ADD COLUMN IF NOT EXISTS "refundedAt" TIMESTAMP(3);
ALTER TABLE "Purchase" ADD COLUMN IF NOT EXISTS "refundShortfall" BIGINT NOT NULL DEFAULT 0;
ALTER TABLE "Purchase" ADD COLUMN IF NOT EXISTS "updatedAt" TIMESTAMP(3);
CREATE UNIQUE INDEX IF NOT EXISTS "Purchase_providerRef_key" ON "Purchase"("providerRef");
CREATE INDEX IF NOT EXISTS "Purchase_method_status_createdAt_idx" ON "Purchase"("method", "status", "createdAt");

-- ---------------------------------------------------------------- PaymentEvent
CREATE TABLE IF NOT EXISTS "PaymentEvent" (
    "id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'RECEIVED',
    "purchaseId" TEXT,
    "payloadHash" TEXT NOT NULL,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processedAt" TIMESTAMP(3),
    CONSTRAINT "PaymentEvent_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "PaymentEvent_provider_eventId_key" ON "PaymentEvent"("provider", "eventId");
CREATE INDEX IF NOT EXISTS "PaymentEvent_purchaseId_idx" ON "PaymentEvent"("purchaseId");
CREATE INDEX IF NOT EXISTS "PaymentEvent_createdAt_idx" ON "PaymentEvent"("createdAt");

-- ---------------------------------------------------------------- VipSubscription
ALTER TABLE "VipSubscription" ADD COLUMN IF NOT EXISTS "kind" TEXT;
ALTER TABLE "VipSubscription" ADD COLUMN IF NOT EXISTS "durationDays" INTEGER;
ALTER TABLE "VipSubscription" ADD COLUMN IF NOT EXISTS "actorId" TEXT;
ALTER TABLE "VipSubscription" ADD COLUMN IF NOT EXISTS "suspendedAt" TIMESTAMP(3);
ALTER TABLE "VipSubscription" ADD COLUMN IF NOT EXISTS "remainingMs" BIGINT;
ALTER TABLE "VipSubscription" ADD COLUMN IF NOT EXISTS "cancelledAt" TIMESTAMP(3);
CREATE INDEX IF NOT EXISTS "VipSubscription_status_expiresAt_idx" ON "VipSubscription"("status", "expiresAt");

-- ---------------------------------------------------------------- VipRewardClaim
CREATE TABLE IF NOT EXISTS "VipRewardClaim" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "dayKey" TIMESTAMP(3) NOT NULL,
    "points" BIGINT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "VipRewardClaim_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "VipRewardClaim_userId_kind_dayKey_key" ON "VipRewardClaim"("userId", "kind", "dayKey");
DO $$ BEGIN
  ALTER TABLE "VipRewardClaim" ADD CONSTRAINT "VipRewardClaim_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ---------------------------------------------------------------- EmailLog (the code itself is never stored)
CREATE TABLE IF NOT EXISTS "EmailLog" (
    "id" TEXT NOT NULL,
    "userId" TEXT,
    "purpose" TEXT NOT NULL,
    "toMasked" TEXT NOT NULL,
    "toHash" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "providerMessageId" TEXT,
    "errorCode" TEXT,
    "errorMessage" TEXT,
    "refType" TEXT,
    "refId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "EmailLog_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "EmailLog_purpose_createdAt_idx" ON "EmailLog"("purpose", "createdAt");
CREATE INDEX IF NOT EXISTS "EmailLog_status_createdAt_idx" ON "EmailLog"("status", "createdAt");
CREATE INDEX IF NOT EXISTS "EmailLog_refType_refId_idx" ON "EmailLog"("refType", "refId");
CREATE INDEX IF NOT EXISTS "EmailLog_toHash_idx" ON "EmailLog"("toHash");

-- ---------------------------------------------------------------- ReferralAdjustment
CREATE TABLE IF NOT EXISTS "ReferralAdjustment" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "delta" INTEGER NOT NULL,
    "type" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "countBefore" INTEGER NOT NULL,
    "countAfter" INTEGER NOT NULL,
    "countsForRewards" BOOLEAN NOT NULL DEFAULT false,
    "rewardGranted" BOOLEAN NOT NULL DEFAULT false,
    "rewardPoints" BIGINT NOT NULL DEFAULT 0,
    "actorId" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ReferralAdjustment_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "ReferralAdjustment_idempotencyKey_key" ON "ReferralAdjustment"("idempotencyKey");
CREATE INDEX IF NOT EXISTS "ReferralAdjustment_userId_createdAt_idx" ON "ReferralAdjustment"("userId", "createdAt");
DO $$ BEGIN
  ALTER TABLE "ReferralAdjustment" ADD CONSTRAINT "ReferralAdjustment_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ---------------------------------------------------------------- ReferralMilestoneAward
CREATE TABLE IF NOT EXISTS "ReferralMilestoneAward" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "milestone" INTEGER NOT NULL,
    "points" BIGINT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ReferralMilestoneAward_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "ReferralMilestoneAward_userId_milestone_key" ON "ReferralMilestoneAward"("userId", "milestone");

-- ---------------------------------------------------------------- AppRelease
CREATE TABLE IF NOT EXISTS "AppRelease" (
    "id" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "build" INTEGER NOT NULL,
    "notesAr" TEXT,
    "notesEn" TEXT,
    "forceUpdate" BOOLEAN NOT NULL DEFAULT false,
    "minSupportedBuild" INTEGER,
    "downloadUrl" TEXT,
    "playUrl" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AppRelease_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "AppRelease_build_key" ON "AppRelease"("build");

-- ---------------------------------------------------------------- append-only ledgers
-- Rows of the points ledger, the admin audit log and the referral-adjustment log can be inserted but never
-- changed or deleted by the application. The only exceptions:
--   * a cascade from a deleted parent user (the parent row is already gone), and
--   * an explicit, deliberate maintenance session: SET LOCAL app.allow_ledger_maintenance = 'on'.
CREATE OR REPLACE FUNCTION tikboz_append_only() RETURNS trigger LANGUAGE plpgsql AS $fn$
DECLARE
  parent_col text := TG_ARGV[0];
  parent_id  text;
  parent_exists boolean;
BEGIN
  IF coalesce(current_setting('app.allow_ledger_maintenance', true), '') = 'on' THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' AND parent_col IS NOT NULL THEN
    EXECUTE format('SELECT ($1).%I::text', parent_col) INTO parent_id USING OLD;
    SELECT EXISTS (SELECT 1 FROM "User" WHERE "id" = parent_id) INTO parent_exists;
    IF NOT parent_exists THEN RETURN OLD; END IF;
  END IF;
  RAISE EXCEPTION 'TIKBOZ: % is append-only (% refused)', TG_TABLE_NAME, TG_OP USING ERRCODE = 'P0001';
END;
$fn$;

DROP TRIGGER IF EXISTS "PointLog_append_only" ON "PointLog";
CREATE TRIGGER "PointLog_append_only" BEFORE UPDATE OR DELETE ON "PointLog"
  FOR EACH ROW EXECUTE FUNCTION tikboz_append_only('userId');

DROP TRIGGER IF EXISTS "AdminLog_append_only" ON "AdminLog";
CREATE TRIGGER "AdminLog_append_only" BEFORE UPDATE OR DELETE ON "AdminLog"
  FOR EACH ROW EXECUTE FUNCTION tikboz_append_only('actorId');

DROP TRIGGER IF EXISTS "ReferralAdjustment_append_only" ON "ReferralAdjustment";
CREATE TRIGGER "ReferralAdjustment_append_only" BEFORE UPDATE OR DELETE ON "ReferralAdjustment"
  FOR EACH ROW EXECUTE FUNCTION tikboz_append_only('userId');
