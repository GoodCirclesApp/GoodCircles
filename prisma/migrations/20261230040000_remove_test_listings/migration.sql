-- Remove the two seeded test listings.
--
-- These are the only listings in production and both belong to the platform's own
-- test shop. They were built to exercise the money path, not to be sold, and they
-- have been publicly searchable at app.goodcircles.org the whole time. Nothing
-- should be on the shelf on 1 January that nobody intends to sell.
--
--   dbb80dcd-24a3-45ca-9310-7ab68b9f9cca  Lawn Mowing - Up to Half an Acre
--   72cc45dd-ff6a-4892-ac3d-0454237881fc  Mississippi Wildflower Honey - 16 oz
--
-- Deleting, not deactivating, because a deactivated listing still sits in the
-- merchant's own product list and would be re-listed by accident one day.
--
-- Transaction.productServiceId and Booking.listingId are required relations with no
-- cascade, so a referenced listing cannot be deleted and the DELETE below would abort
-- the whole migration and fail the deploy. It therefore removes only listings nothing
-- refers to. Anything referenced is deactivated instead, on the next statement, so it
-- leaves the storefront either way and the deploy still succeeds. No sale has ever
-- completed, so the expectation is that both delete outright -- but the guard is what
-- makes that an expectation rather than a gamble on production data.
--
-- The merchant account itself is kept. It is the platform's own Stripe connected
-- account and the only live one.

DELETE FROM "ProductService"
WHERE "id" IN (
  'dbb80dcd-24a3-45ca-9310-7ab68b9f9cca',
  '72cc45dd-ff6a-4892-ac3d-0454237881fc'
)
AND "id" NOT IN (SELECT DISTINCT "productServiceId" FROM "Transaction")
AND "id" NOT IN (SELECT DISTINCT "listingId" FROM "Booking");

UPDATE "ProductService"
SET "isActive" = false
WHERE "id" IN (
  'dbb80dcd-24a3-45ca-9310-7ab68b9f9cca',
  '72cc45dd-ff6a-4892-ac3d-0454237881fc'
);
