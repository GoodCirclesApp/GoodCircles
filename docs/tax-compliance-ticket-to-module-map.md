# Tax Compliance — Ticket-to-Module Mapping

Companion to `tax-compliance-implementation-plan.md`. For each story in `Good_Circles_Tax_Compliance_Build_Plan.pdf`, this table names the **primary** file(s) to create or modify, the **other** files that need coordinated changes, and any SALT gate.

**Conventions used in the table:**
- 🆕 = new file
- ✏️ = existing file to modify
- 🔒 SALT-gated = cannot ship until SALT advisor signs off the matrix Confirmation Register
- Paths are relative to repo root

---

## Epic 1 — Category taxonomy & classification

| Story | Pri | Primary | Coordinated changes | Notes |
|---|---|---|---|---|
| **S1.1** Maintain taxonomy table | P0 | 🆕 `prisma/schema.prisma` (add `TaxCategory` model)<br>🆕 `prisma/seed/tax-categories.ts` | ✏️ `server/src/controllers/adminController.ts` (admin CRUD)<br>🆕 `server/src/routes/adminTaxRoutes.ts` | Seed sourced from matrix workbook (xlsx → JSON one-time export). 🔒 Categories flagged `CONFIRM_PENDING` until SALT sign-off. |
| **S1.2** Merchant self-classifies at onboarding | P0 | ✏️ `server/src/controllers/merchantController.ts` (profile schemas)<br>✏️ `views/MerchantOnboardingView.tsx` | ✏️ `prisma/schema.prisma` (add `Merchant.taxCategoryCode` FK, keep free-text `businessType`) | Block listing creation until a tax category is selected. |
| **S1.3** Item-level category override | P1 | ✏️ `prisma/schema.prisma` (`ProductService.taxCategoryOverride`, `taxCategoryOverrideAuditedBy`)<br>✏️ `server/src/controllers/merchantController.ts` (listing schemas) | ✏️ Listing edit view | Overrides go to the Path D ops queue if they cross regime boundaries (e.g. good → service). |
| **S1.4** Unmapped → Path D queue | P0 | 🆕 `server/src/services/taxRoutingService.ts` (`resolve()` returns `path: 'D'` for unmapped) | ✏️ Admin portal queue view | No code path allowed to silently assert a tax position. |

## Epic 2 — Owned rate table & tax calculation

| Story | Pri | Primary | Coordinated changes | Notes |
|---|---|---|---|---|
| **S2.1** Store owned MS rate table | P0 | 🆕 `prisma/schema.prisma` (add `TaxRate` model with `effectiveDate`/`endDate`)<br>🆕 `prisma/seed/tax-rates-ms.ts` | 🆕 `server/src/controllers/adminController.ts` (rates CRUD) | Effective-dated. Multi-state-ready via `jurisdiction` column even pre-Epic 10. |
| **S2.2** Tax calculation lookup | P0 | 🆕 `server/src/services/taxCalculationService.ts` | ✏️ `server/src/services/pricingService.ts` (consume the lookup per item) | Pure function `(category, destination, discountedBase) → {rate, taxDue, jurisdiction}`. Reject `path: 'B'` inputs (Invariant 2). |
| **S2.3** Municipal levies | P1 | ✏️ `taxCalculationService.ts` (layer municipal table) | ✏️ `prisma/seed/tax-rates-ms.ts` (municipal rows) | 🔒 SALT-gated for prepared-food and lodging until municipal list is confirmed. |

## Epic 3 — Path A: checkout collection

| Story | Pri | Primary | Coordinated changes | Notes |
|---|---|---|---|---|
| **S3.1** Add tax on top at checkout | P0 | ✏️ `server/src/services/pricingService.ts` (extend return shape with `tax_total`, `tax_lines[]`, leave 89/10/1 untouched) | ✏️ `server/src/controllers/checkoutController.ts` (forward tax fields)<br>✏️ `views/CheckoutView.tsx` (render line)<br>✏️ Receipt and confirmation emails | Invariant 1 test: identical cart with tax on/off must produce identical `nonprofitShare`/`platformFee`/`merchantNet`. CI-gated. |
| **S3.2** Tax record + ledger entry per line | P0 | ✏️ `server/src/services/transactionService.ts` (write `TransactionTaxLine` inside the `$transaction`)<br>🆕 `prisma/schema.prisma` (add `TransactionTaxLine`) | 🆕 `server/src/services/taxCollectionLedgerService.ts` (called in same `$transaction`) | Atomic with the `Transaction` write (Invariant 4). Do **not** follow the post-commit pattern used by `TaxReportingService.trackTransaction`. |
| **S3.3** Per-line routing in a single order | P0 | ✏️ `pricingService.ts` (already iterates; verify independence) | Tests in `server/src/services/__tests__/pricingService.spec.ts` | Depends on the `TransactionGroup` decision (see blocking question 1 in plan). |

## Epic 4 — Path B: contractor / real-property job flow

| Story | Pri | Primary | Coordinated changes | Notes |
|---|---|---|---|---|
| **S4.1** Job flow: quote → accept → milestones → settle, no tax line | P0 | 🆕 `prisma/schema.prisma` (`Job`, `JobMilestone`)<br>🆕 `server/src/controllers/jobController.ts`<br>🆕 `server/src/services/jobService.ts`<br>🆕 `server/src/routes/jobRoutes.ts` | ✏️ `server/src/services/transactionService.ts` (accept job-milestone payment context; skip tax routing for Path B) | Path B `TransactionService` call must include `path: 'B'` in metadata so the invariant guard can verify no tax line was written. |
| **S4.2** Capture contract_price, residential_flag, >$10k flag | P1 | 🆕 `Job` model fields | ✏️ Merchant portal job view, quote form | Stored at quote time, immutable on accept. |
| **S4.3** Display contractor's-tax responsibility (informational) | P1 | ✏️ Merchant portal job view | (none) | UI string only; no platform action. |

## Epic 5 — Path C: exempt service + per-line routing

| Story | Pri | Primary | Coordinated changes | Notes |
|---|---|---|---|---|
| **S5.1** Exempt-service lines collect no tax | P0 | ✏️ `taxRoutingService.ts` (returns `path: 'C'` → `taxDue: 0`) | (none) | Falls out of taxonomy if Epic 1 is right. |
| **S5.2** Goods sold by exempt-service merchant route per line through Path A | P1 | ✏️ `pricingService.ts` (per-line routing already exists; confirm by test) | Tests | Salon shampoo (Path A) on the same order as a haircut (Path C, 🔒 SALT-gated for personal care until sign-off). |

## Epic 6 — Path D: hold / conservative default

| Story | Pri | Primary | Coordinated changes | Notes |
|---|---|---|---|---|
| **S6.1** `confirm_pending` or unmapped → Path D | P0 | ✏️ `taxRoutingService.ts` (overrides `defaultPath` to `D` when `confirmStatus = CONFIRM_PENDING`) | (none) | Enforces Invariant 3 at the resolver, not the call sites. |
| **S6.2** Conservative default | P1 | ✏️ `taxRoutingService.ts` (goods-like → Path A with flag; service-like → block + queue) | ✏️ Admin queue view | Documented default; logged on every fall-through. |
| **S6.3** Ops classification queue | P1 | 🆕 admin endpoints `/api/admin/tax/pending-categories`<br>✏️ Admin portal view | (none) | Ops can mark `confirmStatus = CONFIRMED` and move off Path D. |

## Epic 7 — Collection ledger & MS TAP remittance

| Story | Pri | Primary | Coordinated changes | Notes |
|---|---|---|---|---|
| **S7.1** Ledger by jurisdiction + period | P0 | 🆕 `prisma/schema.prisma` (`TaxCollectionLedger`)<br>🆕 `server/src/services/taxCollectionLedgerService.ts` | ✏️ `transactionService.ts` (write inside `$transaction`) | Reconciliation: sum of `TransactionTaxLine` by `(jurisdiction, period)` must equal `TaxCollectionLedger.taxCollected`. Nightly cron alerts on mismatch. |
| **S7.2** Generate MS return figures | P0 | 🆕 `server/src/services/taxRemittanceService.ts`<br>✏️ Admin portal (TAP report view) | (none) | TAP-compatible export format (likely CSV matching MS DOR field layout). |
| **S7.3** File/pay via MS DOR TAP (manual first) | P1 | ✏️ Admin portal (export download + filing-status update) | (none) | Manual at launch; "automate where supported" deferred. |

## Epic 8 — Exemptions, refunds & reversals

| Story | Pri | Primary | Coordinated changes | Notes |
|---|---|---|---|---|
| **S8.1** Capture, validate, store exemption certificates | P1 | 🆕 `prisma/schema.prisma` (`ExemptionCertificate`)<br>🆕 `server/src/controllers/exemptionController.ts`<br>🆕 `server/src/services/exemptionService.ts` | ✏️ User profile view (consumer); ✏️ admin verification view | Manual ops verification at launch; no auto-cross-check with state DBs. |
| **S8.2** Refund/chargeback reverses tax | P0 | ✏️ existing refund flow (search for `TransactionRefund` usages) | ✏️ `taxCollectionLedgerService.ts` (reversal entries) | Proportional to refunded amount. Consistent with 89/10/1 reversal logic. |

## Epic 9 — Invariants, monitoring & audit

| Story | Pri | Primary | Coordinated changes | Notes |
|---|---|---|---|---|
| **S9.1** Enforce invariants 1–4 with alerts | P0 | 🆕 `server/src/services/taxInvariantGuard.ts` | ✏️ `taxCalculationService.ts` (call guard), ✏️ `transactionService.ts` (call guard) | Hard-fails on violation. Audit logs to admin queue. |
| **S9.2** Audit trail (every tax dollar traceable) | P0 | 🆕 reconciliation cron under `server/src/jobs/` (or scheduled-tasks equivalent) | (none) | Compares `TransactionTaxLine` sums vs `TaxCollectionLedger`. Alert path through existing admin notification surface. |
| **S9.3** Annual review workflow | P2 | 🆕 admin view + scheduled reminder | (none) | Recommend bumping to P1 + on-notification (per spec-feasibility note in plan §8). |

## Epic 10 — Multi-state readiness (post-launch)

| Story | Pri | Primary | Coordinated changes | Notes |
|---|---|---|---|---|
| **S10.1** Abstract rate source per state | P2 | ✏️ `taxCalculationService.ts` (interface for rate lookup), 🆕 `RateSource` strategy classes | (none) | "Adding a state is config + data, not a rebuild." |
| **S10.2** Free-feed ingestion (SST / state DOR / Census TIGER) | P2 | 🆕 `server/src/services/rateFeedIngestionService.ts`, ingestion crons | ✏️ `TaxRate` table (allow source-tagged rows) | Effective-dated. No per-transaction vendor. |
| **S10.3** Per-state nexus tracking | P2 | 🆕 `server/src/services/nexusTrackerService.ts` | ✏️ Admin alerts | Watches sales volume per state vs economic-nexus thresholds. |

---

## Cross-cutting dependencies map

```
Epic 1 (taxonomy) ──┬──> Epic 2 (rate table) ──> Epic 3 (Path A) ──┬──> Epic 7 (ledger + TAP)
                    │                                              │
                    ├──> Epic 4 (Path B job flow)                   ├──> Epic 8 (exemptions/refunds)
                    │                                              │
                    ├──> Epic 5 (Path C)                            └──> Epic 9 (invariants/audit)
                    │
                    └──> Epic 6 (Path D / ops queue) ──> Epic 9

Epic 10 (multi-state) depends on Epic 2 + Epic 7; not on the launch path.
```

Run **Epic 6 + Epic 9 in parallel from the start** — they're the safety net, not late-game polish.

---

## SALT-gated rows (do not enable for automated collection until sign-off)

Per `Good_Circles_Tax_Architecture_Overview.pdf` §9 and routing spec §10. Exact category list pending matrix-workbook read.

- ☐ Facilitator collection duty for **admissions, lodging, transportation**
- ☐ Exempt status of **personal-care services** + taxability of their retail products
- ☐ Taxability of **specified digital products and SaaS**
- ☐ **Residential ≤$10k** treatment of building trades; **painting/landscaping** classification
- ☐ **Municipal prepared-food/lodging levies** by city

All other rows tagged CONFIRM in the matrix workbook fall under the same gate.

---

## Story counts

- **P0 (launch)**: 13 stories — S1.1, S1.2, S1.4, S2.1, S2.2, S3.1, S3.2, S3.3, S4.1, S5.1, S6.1, S7.1, S7.2, S8.2, S9.1, S9.2
- **P1 (soon after)**: 9 stories — S1.3, S2.3, S4.2, S4.3, S5.2, S6.2, S6.3, S7.3, S8.1
- **P2 (multi-state)**: 4 stories — S9.3, S10.1, S10.2, S10.3
