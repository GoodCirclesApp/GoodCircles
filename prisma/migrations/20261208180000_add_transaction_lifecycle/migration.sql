-- Transaction lifecycle state.
--
-- Rows are written BEFORE the customer pays (createCheckout creates the row and
-- then redirects to Stripe Checkout), and there was no status column, so every
-- abandoned checkout counted permanently toward gross sales, nonprofit shares
-- and merchant net.
--
-- Purely additive: every column is defaulted or nullable, no backfill, no table
-- rewrite (a constant DEFAULT on ADD COLUMN is metadata-only on Postgres 11+).
-- Reversible by dropping the three columns and the two indexes.
--
-- The DEFAULT is intentionally 'COMPLETED', not 'PENDING': existing rows pre-date
-- the lifecycle and must keep counting as they do today. A 'PENDING' default would
-- retroactively zero every historical figure on the platform. Correcting any
-- genuinely-abandoned historical rows is a separate reconciliation against Stripe.

ALTER TABLE "Transaction"
  ADD COLUMN "status"       TEXT NOT NULL DEFAULT 'COMPLETED',
  ADD COLUMN "completedAt"  TIMESTAMP(3),
  ADD COLUMN "neighborPays" DECIMAL(12,2);

CREATE INDEX "Transaction_status_idx" ON "Transaction"("status");
CREATE INDEX "Transaction_status_createdAt_idx" ON "Transaction"("status", "createdAt");
