-- Dual pricing: record what was charged and what the uplift covered.
--
-- All three are NULLABLE with no default and no backfill. Deliberately NOT
-- defaulted to 0: that would assert historical rows collected no uplift, which
-- is true in substance (the card price was never charged) but would be
-- indistinguishable from a card sale that genuinely collected nothing once the
-- card price is live. NULL means "predates dual pricing" and is honest.
--
-- Additive only: no drops, no renames, no type changes, no data rewritten.
-- Postgres adds a nullable column without rewriting the table, so this is
-- near-instant. Reversible with DROP COLUMN.
ALTER TABLE "Transaction"
  ADD COLUMN "amountCharged"      DECIMAL(12,2),
  ADD COLUMN "cardCostUplift"     DECIMAL(12,2),
  ADD COLUMN "processorFeeActual" DECIMAL(12,2);
