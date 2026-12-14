# HELD MIGRATION — Transaction lifecycle state (`status`, `neighborPays`)

> **STATUS: APPLIED** as `prisma/migrations/20261208180000_add_transaction_lifecycle/`.
>
> This header said DO NOT APPLY long after it had been applied, which is worse
> than no header: it describes a known revenue-counting defect as unfixed, so
> anyone reading it would think abandoned checkouts still count as sales. They
> do not — `status` and `neighborPays` exist, checkout writes PENDING, the
> webhook promotes to COMPLETED, and every financial aggregate filters on
> COMPLETED (verified 2026-12-13 across adminController, adminImpactController
> and impactController). Kept for the rationale below.
>
> ~~**DO NOT APPLY WITHOUT OWNER APPROVAL.**~~
> Pushing a Prisma migration to `main` triggers Railway's `prisma migrate deploy` on boot. This migration is intentionally **not** added to `prisma/schema.prisma` or `prisma/migrations/` yet, so nothing deploys until you approve it. Same operating rule as the tax scaffolding migration — shown first.

**Prepared 2026-12-08.** Fixes two defects found by reading the payment path end to end.

---

## 1. Why

### `status` — abandoned checkouts are counted as revenue, permanently

Three facts compound today:

1. `paymentController.createCheckout` writes the `Transaction` row **before** redirecting the customer to Stripe Checkout.
2. The `Transaction` model has **no status column**. Nothing in the codebase sets a transaction status, because there is nowhere to set one.
3. `adminImpactController` aggregates with **no `where` clause**:
   `prisma.transaction.aggregate({ _count: { id: true }, _sum: { grossAmount: true, discountAmount: true, nonprofitShare: true, merchantNet: true } })`

So a shopper who reaches Stripe Checkout and closes the tab leaves behind a row that counts forever toward gross sales, the nonprofit's share and the merchant's net. There is no cleanup job and no reconciliation against Stripe.

This also corrupts the Mississippi commercial co-venturer accounting: the 30-day statement owed to each nonprofit would overstate what it is due.

### `neighborPays` — what the customer actually paid is not stored

`calculateDistribution` computes `neighborPays` correctly and then discards it. Three call sites re-derive it from stored fields, and one of them was wrong: the receipt emails used `grossAmount − discountAmount`, which is only correct in `PRICE_REDUCTION` mode. In waived and `PLATFORM_CREDITS` modes the customer pays full MSRP, so receipts understated the charge by the discount amount — $15 on a $150 order.

That has been patched in code (2026-12-08) by routing every caller through a single `neighborPaysFromTransaction()` helper in `lib/splitRates.ts`. Persisting the value removes the re-derivation entirely and makes the ledger self-describing.

---

## 2. Prisma schema additions

Add to `model Transaction { … }`:

```prisma
  // ── Lifecycle state ────────────────────────────────────────────────────────
  // PENDING at creation (before the customer pays), COMPLETED when the Stripe
  // webhook confirms, FAILED / ABANDONED / REFUNDED thereafter. Every aggregate
  // and every nonprofit statement MUST filter on status = 'COMPLETED'.
  status        String    @default("COMPLETED")
  completedAt   DateTime?

  // What the neighbor was actually charged, in dollars. Differs from
  // grossAmount - discountAmount in waived and PLATFORM_CREDITS modes, where the
  // neighbor pays full MSRP and the discount is routed elsewhere.
  neighborPays  Decimal?  @db.Decimal(12, 2)

  @@index([status])
```

**Why `@default("COMPLETED")` and not `"PENDING"`:** existing rows pre-date the lifecycle and must keep counting as they do now, so the default preserves current aggregate behaviour on deploy. New rows are written with an explicit `status: 'PENDING'` by the code change below. A default of `PENDING` would retroactively zero every historical figure on the platform.

---

## 3. Equivalent raw SQL (what `migrate deploy` will run)

```sql
ALTER TABLE "Transaction"
  ADD COLUMN "status"       TEXT NOT NULL DEFAULT 'COMPLETED',
  ADD COLUMN "completedAt"  TIMESTAMP(3),
  ADD COLUMN "neighborPays" DECIMAL(12,2);

CREATE INDEX "Transaction_status_idx" ON "Transaction"("status");
```

Purely additive. Every column is defaulted or nullable, no backfill, no data loss, existing rows unaffected. Reversible by dropping the three columns and the index.

---

## 4. Code changes that must land WITH it

The migration alone changes nothing. These go in the same commit:

1. **`paymentController.createCheckout`** — write `status: 'PENDING'` and `neighborPays: distribution.neighborPays` on create.
2. **`paymentController.handleWebhook`** — on `checkout.session.completed`, set `status: 'COMPLETED'` and `completedAt: new Date()`. Guard it: only promote from `PENDING`, so a replayed event cannot resurrect a refunded row.
3. **`transactionService.processTransaction`** — internal/QR transactions settle synchronously, so write `status: 'COMPLETED'` and `completedAt` directly.
4. **Every aggregate and listing** — add `where: { status: 'COMPLETED' }`. Known sites: `adminImpactController` (the unfiltered `aggregate`, the `groupBy` and the `findMany` beside it), `neighborController.getImpactData`, `leaderboardController`, the nonprofit statement/export path, and `TaxReportingService.trackTransaction`'s callers.
5. **Receipt emails** — once `neighborPays` is persisted, read the column instead of calling `neighborPaysFromTransaction()`.

---

## 5. What this migration does NOT fix

**Historical inflation is not corrected.** Defaulting existing rows to `COMPLETED` deliberately preserves today's numbers. If the production database already holds abandoned-checkout rows, they stay counted.

Before launch, reconcile the existing `Transaction` table against Stripe: any row with a `stripeCheckoutSessionId` whose session never completed should be set to `ABANDONED`. That is a one-off script, not part of this migration, and it needs the live Stripe key. **It should run before the first nonprofit statement goes out**, since those statements are a representation to a charity about money it is owed.
