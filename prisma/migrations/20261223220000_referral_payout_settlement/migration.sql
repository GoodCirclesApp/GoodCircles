-- Separate "the nonprofit earned this" from "Good Circles has paid it".
--
-- ReferralBonusPayout.paidAt was `DateTime @default(now())`, so every row was
-- stamped paid at the moment the obligation was recorded -- while nothing had
-- been paid at all. An admin screen reading paidAt would have reported every
-- bonus as settled on the day it was earned. The old value is the time the
-- bonus was EARNED, so it moves to earnedAt and paidAt becomes nullable and
-- empty until a person records a real payment.
--
-- Nothing has ever actually been paid: the custodial wallet that used to absorb
-- these was removed on 22 December 2026 and Connect transfers are still in test
-- mode. Production holds zero payout rows, so the UPDATEs below touch nothing
-- there; they are correct for development databases that do hold rows.

ALTER TABLE "ReferralBonusPayout" ADD COLUMN "earnedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
UPDATE "ReferralBonusPayout" SET "earnedAt" = "paidAt";

ALTER TABLE "ReferralBonusPayout" ALTER COLUMN "paidAt" DROP NOT NULL;
ALTER TABLE "ReferralBonusPayout" ALTER COLUMN "paidAt" DROP DEFAULT;
UPDATE "ReferralBonusPayout" SET "paidAt" = NULL;

-- OWED on creation; PAID only once an admin records an outside-the-app payment.
ALTER TABLE "ReferralBonusPayout" ADD COLUMN "status" TEXT NOT NULL DEFAULT 'OWED';

-- How the money actually left the Good Circles bank account, recorded by hand.
-- No bank or routing numbers are stored here, deliberately: the reference is
-- the admin's own confirmation number for a payment made in their bank.
ALTER TABLE "ReferralBonusPayout" ADD COLUMN "paymentMethod" TEXT;
ALTER TABLE "ReferralBonusPayout" ADD COLUMN "paymentReference" TEXT;
ALTER TABLE "ReferralBonusPayout" ADD COLUMN "paidByUserId" TEXT;

-- What the coverage looked like at the moment of payment, so the decision can
-- be audited later even after more sales change the running totals.
ALTER TABLE "ReferralBonusPayout" ADD COLUMN "platformFeesAtPayout" DECIMAL(65,30);

-- Set only when an admin pays a bonus the platform fees do not cover.
ALTER TABLE "ReferralBonusPayout" ADD COLUMN "overrideReason" TEXT;

CREATE INDEX "ReferralBonusPayout_status_idx" ON "ReferralBonusPayout"("status");

ALTER TABLE "ReferralBonusPayout"
  ADD CONSTRAINT "ReferralBonusPayout_paidByUserId_fkey"
  FOREIGN KEY ("paidByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
