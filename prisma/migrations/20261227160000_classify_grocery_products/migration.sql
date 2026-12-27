-- Split existing products into the two tax classes.
--
-- Products are grocery (5%) or non-grocery (7%). The category decides it, and
-- "Groceries & Staples" is the only category of the twenty-three that is food
-- for human consumption.
--
-- Data only: no column is added, dropped or retyped.
--
-- Scoped to rows still carrying the STANDARD default, so a listing somebody
-- deliberately set stays as they set it. That matters for the real exception --
-- prepared or hot food sold under a grocery category is standard-rated, and this
-- must not quietly undo that.
--
-- Dining is deliberately NOT included. It is prepared food, which Mississippi
-- excludes from the reduced rate. Pet Care is excluded for the same reason in
-- reverse: pet food is food, but not food for human consumption. Classifying
-- either as grocery would under-collect, and under-collected tax is the
-- platform's liability rather than the buyer's.
UPDATE "ProductService"
SET "taxClass" = 'GROCERY'
WHERE "category" = 'Groceries & Staples'
  AND "taxClass" = 'STANDARD';
