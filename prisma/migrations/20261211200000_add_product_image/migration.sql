-- Give merchants somewhere to put a real photograph of what they are selling.
--
-- Until now ProductService had no image column, which is why the marketplace
-- substituted stock photography by category. Nullable with no backfill: existing
-- rows stay NULL and render an honest placeholder, because we have no photographs
-- for them.
ALTER TABLE "ProductService" ADD COLUMN "imageUrl" TEXT;
