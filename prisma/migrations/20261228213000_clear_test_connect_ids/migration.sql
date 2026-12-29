-- Cutover to live Stripe: drop Connect account ids left over from test mode.
--
-- A test-mode connected account does not exist in live mode. Onboarding only
-- creates an account when the column is empty --
--   if (!merchant.stripeAccountId) { createConnectAccount(...) }
-- -- so a stale id convinces the app the merchant is already connected, skips
-- onboarding, and then fails on every Stripe call made with that id. The
-- merchant cannot fix it themselves; there is no reconnect path in the UI.
--
-- WHY THE EXCLUSION LIST, AND WHY IT MATTERS MORE THAN THE UPDATE:
-- An earlier draft of this file cleared the column unconditionally, on the
-- grounds that no real connected account existed. That was true when it was
-- written and false a few hours later: acct_1UrfejGle2nNR5Nq is Good Circles'
-- own live merchant account (shop@goodcircles.org), created 28 Dec, charges and
-- payouts enabled. Running the unconditional version would have stranded it in
-- exactly the way this migration exists to prevent.
--
-- Live and test account ids are both 'acct_'-prefixed, so they cannot be told
-- apart by shape. Known-live ids are therefore named explicitly. ANY ACCOUNT
-- THAT GOES LIVE BEFORE THIS MIGRATION DEPLOYS MUST BE ADDED TO THIS LIST.
--
-- Verified against live Stripe immediately before deploying: GET /v1/accounts
-- returned exactly one connected account, acct_1UrfejGle2nNR5Nq, charges and
-- payouts enabled. No nonprofit account exists in live mode. Every other id
-- held in these columns therefore points at a test account that cannot be used
-- for real money.
--
-- This INCLUDES the one nonprofit on the platform, which has not completed
-- Stripe onboarding. Keeping its stale id would be the lockout this migration
-- exists to prevent: onboarding is skipped whenever the column is filled, so
-- that nonprofit could never connect and has no way to fix it from the UI.
-- Clearing it is what restores their ability to onboard. The nonprofit RECORD
-- is untouched -- this nulls one column and deletes nothing.
--
-- Ordering, which is the live risk: migrations run at boot, so this must deploy
-- BEFORE any further real onboarding, not after. A merchant who connects for
-- real in between would be cleared by it.
UPDATE "Merchant"
   SET "stripeAccountId" = NULL
 WHERE "stripeAccountId" IS NOT NULL
   AND "stripeAccountId" NOT IN ('acct_1UrfejGle2nNR5Nq');

UPDATE "Nonprofit"
   SET "stripeAccountId" = NULL
 WHERE "stripeAccountId" IS NOT NULL
   AND "stripeAccountId" NOT IN ('acct_1UrfejGle2nNR5Nq');
