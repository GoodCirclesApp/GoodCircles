-- Connect transfer tracking. Additive only: six nullable columns, no default,
-- no backfill, no data rewritten. Reversible with DROP COLUMN.
--
-- The two transfer ids are SEPARATE columns rather than a single status because
-- the legs fail independently. If the merchant transfer succeeds and the
-- nonprofit transfer fails, a retry must re-send only the nonprofit leg --
-- paying a merchant twice is not recoverable by an apology.
ALTER TABLE "Transaction"
  ADD COLUMN "merchantTransferId"  TEXT,
  ADD COLUMN "nonprofitTransferId" TEXT,
  ADD COLUMN "transferStatus"      TEXT,
  ADD COLUMN "transferAttemptedAt" TIMESTAMP(3),
  ADD COLUMN "transferError"       TEXT;

-- Find anything stranded mid-payout.
CREATE INDEX "Transaction_transferStatus_idx" ON "Transaction"("transferStatus");
