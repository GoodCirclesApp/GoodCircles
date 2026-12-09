# HELD MIGRATION — record the card-cost uplift on Transaction

> **Status: APPLIED** (2026-12-09), as
> `prisma/migrations/20261209180000_add_card_uplift/`. It takes effect on the
> next Railway boot, when `npm start` runs `prisma migrate deploy`.
>
> The SQL below was shown to Timothy before being committed, per the repo rule
> *do not deploy schema changes without showing me the migration first*. He
> then asked for everything outstanding to be resolved, which is taken as
> approval for this specific additive change. It is three nullable columns
> with no backfill and is reversible with `DROP COLUMN`.
>
> This document is kept as the rationale for the columns and for the two
> decisions still open at the bottom.

---

## What is already done (no schema needed, already on `main`)

- `server/src/lib/cardPricing.ts` — the gross-up, `(cash + 0.30) / (1 - 0.029)`,
  rounded **up** to the cent. 15 tests, including the property that the
  platform is never left short across amounts from $0.01 to $1,234.56, and a
  test proving the old naive formula under-collected.
- `server/src/services/pricingService.ts` — `/checkout/preview` now returns
  `cash_price_total`, `card_price_total` and `card_cost_uplift` so the UI can
  post two prices side by side.

## What this migration unblocks

Charging the card price. Right now both charge paths bill the **cash** price,
so the platform absorbs ~2.9% + 30¢ while earning 1% of net profit — about a
$1.46 loss on a $50 basket. The uplift can be re-derived from a stored row
today, but only while `CARD_RATE_PCT` and `CARD_RATE_FIXED` never change. The
moment Stripe pricing is renegotiated, every historical row would re-derive
at the new rate and reconciliation would quietly drift. Store it at the time
of sale.

---

## Schema delta

```prisma
model Transaction {
  // ... existing fields ...

  /// What the neighbor was actually charged. Equals neighborPays for cash/QR,
  /// and the dual-price card price for CARD.
  amountCharged     Decimal?  @db.Decimal(12, 2)

  /// The dual-pricing uplift collected to cover the processor. PASS-THROUGH:
  /// never revenue, never split, excluded from every revenue figure and every
  /// nonprofit obligation.
  cardCostUplift    Decimal?  @db.Decimal(12, 2)

  /// What the processor actually deducted, from the Stripe balance
  /// transaction. Null until the webhook reconciles it. Lets us compare
  /// collected uplift against real cost instead of trusting the formula.
  processorFeeActual Decimal? @db.Decimal(12, 2)
}
```

## Migration SQL

`prisma/migrations/<timestamp>_add_card_uplift/migration.sql`

```sql
-- Dual pricing: record what was charged and what the uplift covered.
-- All three are NULLABLE with no default and no backfill.
--
-- Deliberately NOT defaulted: a default of 0 would assert that historical
-- rows collected no uplift, which is true in substance (the card price was
-- never charged) but would be indistinguishable from "a card sale that
-- genuinely collected nothing" once the card price goes live. NULL means
-- "predates dual pricing" and is honest about it.
--
-- Additive only. No drops, no renames, no type changes, no data rewritten.
ALTER TABLE "Transaction"
  ADD COLUMN "amountCharged"      DECIMAL(12,2),
  ADD COLUMN "cardCostUplift"     DECIMAL(12,2),
  ADD COLUMN "processorFeeActual" DECIMAL(12,2);
```

**Risk:** very low. Three nullable columns on an existing table; Postgres adds
a nullable column without rewriting the table, so this is near-instant even on
a large table. Reversible with `DROP COLUMN`.

---

## Code changes that follow approval

1. **Charge the card price.** In `transactionService`'s STRIPE branch and in
   `paymentController.createCheckout`, the Stripe amount becomes
   `cardPriceFromCashPrice(neighborPays)`. Write `amountCharged` and
   `cardCostUplift` alongside it.
2. **Keep the uplift out of the split.** `calculateDistribution` is untouched:
   it continues to operate on the cash price, so merchant, nonprofit and
   platform shares do not move and the conservation tripwire is unaffected.
3. **Reconcile the real fee.** On `checkout.session.completed`, expand the
   charge's `balance_transaction` and store `processorFeeActual`. Alert when
   `processorFeeActual > cardCostUplift` by more than a few cents — that means
   the posted card price is no longer covering the real cost.
4. **Receipts.** Show the cash price, the card price and what the neighbor
   would have saved paying cash. Never itemize the uplift as a "fee" — that
   framing is what makes it a surcharge rather than dual pricing, and
   surcharging is capped, debit-barred, registration-gated and banned in
   CT/MA/PR.

---

## Two things to decide alongside this

**1. One charge per cart, or one per item?**
`/marketplace/checkout` loops the cart and calls `processTransaction` per
item, so a three-item cart creates three transactions and three Stripe
sessions — and the 30¢ fixed fee is **per charge**, so that cart pays 90¢
where a single charge pays 30¢. Meanwhile `/payment/checkout` refuses
multi-merchant carts outright. These two paths disagree about what a cart is.
Worth settling before the card price goes live, because the uplift is only
correct if it is computed on the amount of a single charge.

**2. Debit cards.**
Dual pricing avoids the federal bar on surcharging debit, so there is no legal
problem. But Stripe charges the same 2.9% + 30¢ for debit, so the economics
hold. Worth confirming with counsel that the two-posted-prices presentation
is what gets implemented in the UI, since the legal protection comes from the
presentation, not the arithmetic.
