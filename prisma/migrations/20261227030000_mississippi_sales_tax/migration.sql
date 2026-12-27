-- Mississippi sales tax collection.
--
-- Additive only. Four columns, every one with a server-side DEFAULT, so
-- Postgres backfills existing rows itself and no application code runs as part
-- of the migration.
--
-- Defaults are chosen so that existing rows describe what actually happened:
-- transactions written before this migration collected no tax, so taxCollected
-- and taxRate default to 0 rather than to the current rate. Backfilling them
-- with 7% would assert that tax was charged on sales where it was not.
--
-- Products default to STANDARD because Mississippi's default is taxable, and
-- under-collecting is the platform's liability while over-collecting is a
-- refundable error. Each product's class still needs a human decision; the
-- default is the safe starting point, not the answer.
ALTER TABLE "ProductService"
  ADD COLUMN "taxClass" TEXT NOT NULL DEFAULT 'STANDARD';

ALTER TABLE "Transaction"
  ADD COLUMN "taxCollected" DECIMAL(65,30) NOT NULL DEFAULT 0,
  ADD COLUMN "taxRate" DECIMAL(65,30) NOT NULL DEFAULT 0,
  ADD COLUMN "taxClass" TEXT NOT NULL DEFAULT 'STANDARD';
