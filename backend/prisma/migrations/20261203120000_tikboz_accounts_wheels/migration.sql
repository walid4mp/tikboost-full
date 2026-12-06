-- TIKBOZ v1.5 — verified e-mail, session version, anonymised deletion, main-wheel upgrades,
-- referral wheel + leaderboard. STRICTLY ADDITIVE and idempotent: nothing is dropped, truncated or rewritten.

-- 1) User columns. Existing accounts are grandfathered as verified, ONLY in the run that adds the column
--    (so a re-run can never auto-verify a genuinely new, unverified signup).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'User' AND column_name = 'emailVerified') THEN
    ALTER TABLE "User" ADD COLUMN "emailVerified" BOOLEAN NOT NULL DEFAULT false;
    ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "emailVerifiedAt" TIMESTAMP(3);
    UPDATE "User" SET "emailVerified" = true, "emailVerifiedAt" = COALESCE("createdAt", NOW());
  END IF;
END $$;
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "emailVerifiedAt" TIMESTAMP(3);
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "authProvider" TEXT NOT NULL DEFAULT 'PASSWORD';
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "sessionVersion" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "deletedAt" TIMESTAMP(3);
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "signupIp" TEXT;

-- 2) Main wheel upgrades
ALTER TABLE "WheelPrize" ADD COLUMN IF NOT EXISTS "type" TEXT NOT NULL DEFAULT 'POINTS';
ALTER TABLE "WheelPrize" ADD COLUMN IF NOT EXISTS "giftText" TEXT;
ALTER TABLE "SpinLog" ADD COLUMN IF NOT EXISTS "requestId" TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "SpinLog_requestId_key" ON "SpinLog"("requestId");
CREATE INDEX IF NOT EXISTS "SpinLog_prizeId_idx" ON "SpinLog"("prizeId");

-- 3) E-mail OTP
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'EmailOtpPurpose') THEN
    CREATE TYPE "EmailOtpPurpose" AS ENUM ('VERIFY_EMAIL', 'DELETE_ACCOUNT');
  END IF;
END $$;
CREATE TABLE IF NOT EXISTS "EmailOtp" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "purpose" "EmailOtpPurpose" NOT NULL,
  "codeHash" TEXT NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "consumedAt" TIMESTAMP(3),
  "requestIp" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "EmailOtp_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "EmailOtp_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "EmailOtp_userId_purpose_createdAt_idx" ON "EmailOtp"("userId", "purpose", "createdAt");

-- 4) Referral invites (one row per invited user; refereeId UNIQUE => an invite is never counted twice)
CREATE TABLE IF NOT EXISTS "ReferralInvite" (
  "id" TEXT NOT NULL,
  "referrerId" TEXT NOT NULL,
  "refereeId" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "rejectReason" TEXT,
  "qualifiedAt" TIMESTAMP(3),
  "isLegacy" BOOLEAN NOT NULL DEFAULT false,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ReferralInvite_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ReferralInvite_referrerId_fkey" FOREIGN KEY ("referrerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "ReferralInvite_refereeId_fkey" FOREIGN KEY ("refereeId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "ReferralInvite_not_self" CHECK ("referrerId" <> "refereeId")
);
CREATE UNIQUE INDEX IF NOT EXISTS "ReferralInvite_refereeId_key" ON "ReferralInvite"("refereeId");
CREATE INDEX IF NOT EXISTS "ReferralInvite_referrerId_status_idx" ON "ReferralInvite"("referrerId", "status");
CREATE INDEX IF NOT EXISTS "ReferralInvite_status_qualifiedAt_idx" ON "ReferralInvite"("status", "qualifiedAt");

-- Historical referrals (User.referredById) are kept as QUALIFIED legacy invites so nobody loses history.
INSERT INTO "ReferralInvite" ("id", "referrerId", "refereeId", "status", "qualifiedAt", "isLegacy", "createdAt")
SELECT md5(u."id" || ':legacy-invite')::uuid::text, u."referredById", u."id", 'QUALIFIED', u."createdAt", true, u."createdAt"
FROM "User" u
WHERE u."referredById" IS NOT NULL AND u."referredById" <> u."id"
ON CONFLICT ("refereeId") DO NOTHING;

-- 5) Referral wheel
CREATE TABLE IF NOT EXISTS "ReferralWheelPrize" (
  "id" TEXT NOT NULL,
  "label" TEXT NOT NULL,
  "points" BIGINT NOT NULL DEFAULT 0,
  "type" TEXT NOT NULL DEFAULT 'POINTS',
  "giftText" TEXT,
  "weight" INTEGER NOT NULL DEFAULT 10,
  "color" TEXT NOT NULL DEFAULT '#7c4dff',
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "sortOrder" INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT "ReferralWheelPrize_pkey" PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "ReferralSpin" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "prizeId" TEXT NOT NULL,
  "prizeLabel" TEXT NOT NULL,
  "points" BIGINT NOT NULL,
  "invitesConsumed" INTEGER NOT NULL,
  "roundKey" TEXT NOT NULL,
  "requestId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ReferralSpin_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ReferralSpin_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ReferralSpin_prizeId_fkey" FOREIGN KEY ("prizeId") REFERENCES "ReferralWheelPrize"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "ReferralSpin_requestId_key" ON "ReferralSpin"("requestId");
CREATE INDEX IF NOT EXISTS "ReferralSpin_userId_createdAt_idx" ON "ReferralSpin"("userId", "createdAt");
CREATE INDEX IF NOT EXISTS "ReferralSpin_roundKey_idx" ON "ReferralSpin"("roundKey");
CREATE TABLE IF NOT EXISTS "ReferralWheelRound" (
  "id" TEXT NOT NULL,
  "roundKey" TEXT NOT NULL,
  "startsAt" TIMESTAMP(3) NOT NULL,
  "endsAt" TIMESTAMP(3),
  "notifiedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ReferralWheelRound_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "ReferralWheelRound_roundKey_key" ON "ReferralWheelRound"("roundKey");
CREATE TABLE IF NOT EXISTS "ReferralContestAward" (
  "id" TEXT NOT NULL,
  "contestKey" TEXT NOT NULL,
  "rank" INTEGER NOT NULL,
  "userId" TEXT NOT NULL,
  "points" BIGINT NOT NULL,
  "invites" INTEGER NOT NULL,
  "label" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ReferralContestAward_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ReferralContestAward_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "ReferralContestAward_contestKey_rank_key" ON "ReferralContestAward"("contestKey", "rank");
CREATE UNIQUE INDEX IF NOT EXISTS "ReferralContestAward_contestKey_userId_key" ON "ReferralContestAward"("contestKey", "userId");
CREATE INDEX IF NOT EXISTS "ReferralContestAward_contestKey_idx" ON "ReferralContestAward"("contestKey");
