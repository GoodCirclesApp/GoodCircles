-- Interest list: record WHERE the request came from.
--
-- "Bring Good Circles to my city" previously wrote to WaitlistOverflow, which
-- stored only an email and a role -- so the one fact the form exists to collect
-- was being thrown away. These two columns keep it.
--
-- Additive and reversible. Both nullable with no default, so existing rows are
-- untouched and nothing is rewritten; adding a nullable column in Postgres is a
-- catalogue-only change and does not rewrite the table.

ALTER TABLE "WaitlistOverflow" ADD COLUMN "city"  TEXT;
ALTER TABLE "WaitlistOverflow" ADD COLUMN "state" TEXT;

-- For counting demand by state when choosing the next market.
CREATE INDEX "WaitlistOverflow_state_idx" ON "WaitlistOverflow"("state");
