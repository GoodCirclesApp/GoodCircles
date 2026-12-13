-- Merchant review workflow.
--
-- Approval already existed as a single boolean. Declining had nowhere to live,
-- so a rejected applicant sat in the queue forever with no record of the
-- decision or its reason, and no way to tell them why.
--
-- `isVerified` remains the authoritative gate for listing publicly and taking
-- payment. These columns record the review itself. Both are written together by
-- the admin endpoints so they cannot diverge.
ALTER TABLE "Merchant" ADD COLUMN "verificationStatus" TEXT NOT NULL DEFAULT 'PENDING';
ALTER TABLE "Merchant" ADD COLUMN "reviewedAt" TIMESTAMP(3);
ALTER TABLE "Merchant" ADD COLUMN "reviewNote" TEXT;

-- Backfill the one state that is already known: a merchant carrying
-- isVerified = true was approved, whenever that happened.
UPDATE "Merchant"
   SET "verificationStatus" = 'APPROVED',
       "reviewedAt" = COALESCE("onboardedAt", CURRENT_TIMESTAMP)
 WHERE "isVerified" = true;
