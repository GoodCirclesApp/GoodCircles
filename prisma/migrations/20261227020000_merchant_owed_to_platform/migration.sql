-- Merchant debt to the platform from refunds that could not be clawed back.
--
-- Additive and non-destructive: one nullable-by-default numeric column with a
-- server-side DEFAULT, so existing rows are backfilled to 0 by Postgres itself
-- and no application code is required for the migration to be correct.
--
-- No index: this is read one merchant at a time, on the merchant's own row,
-- immediately before a transfer. There is no query that scans by this column.
ALTER TABLE "Merchant"
  ADD COLUMN "owedToPlatform" DECIMAL(10,2) NOT NULL DEFAULT 0;
