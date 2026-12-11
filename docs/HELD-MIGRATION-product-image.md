# HELD MIGRATION — product images

**Status: NOT APPLIED. Needs Timothy's approval before it goes to `main`.**

Held because committing a migration to `main` auto-applies it on the next Railway
boot, and the repo rule is that schema changes are shown before they are deployed.

## The problem this fixes

`ProductService` has no image column. There is nowhere for a merchant to store a
photograph of the thing they are selling.

That absence is why the marketplace invented pictures. `marketplaceController`
held a table of 43 Unsplash URLs and assigned one to every listing by category,
without reference to anything the merchant provided:

```ts
imageUrl: getImageForProduct(listing.category, index),
```

So a neighbour browsing the marketplace saw a professional product photograph and
had every reason to believe it was a photograph of that merchant's product. It was
also visibly wrong: the photo was keyed on the listing's position in the result
set, so the same product showed different images depending on sort, page or
filter, and the detail endpoint always passed position `0`, so the grid and the
detail page disagreed about the same item.

That substitution has been removed. Until this migration is applied:

- the API returns `imageUrl: null` for every listing
- the client renders `ImagePlaceholder` (a monogram and "No photo provided")
- the "Image URL" field in the merchant listing form is **disabled**, because
  anything typed into it was being discarded without telling the merchant, and
  the upload button beside it had no handler at all

## The migration

```sql
-- migrations/<timestamp>_add_product_image/migration.sql
ALTER TABLE "ProductService" ADD COLUMN "imageUrl" TEXT;
```

Schema change:

```prisma
model ProductService {
  // ...
  upc         String?
  imageUrl    String?   // merchant-supplied product photograph
  isActive    Boolean   @default(true)
}
```

Nullable, no default, no backfill. Existing rows get `NULL` and keep rendering the
placeholder, which is correct — we have no photographs for them.

## What to do after applying it

1. Return the real column: in `marketplaceController`, both sites become
   `imageUrl: listing.imageUrl ?? null` (the grid site and the detail site).
2. Persist it on create and update in `merchantController`'s listing handlers.
3. Re-enable the form field in `components/MerchantListings.tsx` — remove the
   `disabled`/`readOnly` and restore the `onChange`.
4. Decide how images arrive. A URL field is the cheap option but puts us at the
   mercy of whatever host the merchant picks, including hotlinking and dead links.
   Uploading to the Railway bucket already used for backups is the better answer
   and needs its own decision.
5. Validate what is accepted — scheme, host, size — before it renders to
   neighbours.

## Note

Do not reintroduce a stock-photo fallback for listings without images. An empty
frame is honest, and it gives the merchant a reason to upload a real photograph,
which is the outcome we want.
