-- A referral bonus tier may be paid at most once per referral.
--
-- checkReferralBonuses decides what to pay by reading the payouts already made
-- and inserting the rest. Two callers running concurrently -- a redelivered
-- Stripe webhook, or a webhook arriving beside a settled-now sale -- both read
-- that list before either writes, so both pay the same tier. Only the database
-- can settle this.
--
-- Safe to apply: ReferralBonusPayout is empty in production (confirmed against
-- the backup of 22 December 2026), so there are no duplicates to block the
-- index. If this ever runs against data that does contain duplicates it will
-- fail loudly rather than silently discard a payout, which is correct.
CREATE UNIQUE INDEX "ReferralBonusPayout_referralId_tierId_key"
  ON "ReferralBonusPayout"("referralId", "tierId");
