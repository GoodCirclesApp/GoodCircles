-- Reconciliation periods: a locked record of money already accounted for.
--
-- Each reconcile closes everything settled up to a moment and records what the
-- totals were. The next run starts where this one ended, so funds are never
-- counted twice and never silently skipped.
--
-- Totals are STORED rather than recomputed on demand. A transaction can be
-- refunded after a period closes, which would change any figure derived from
-- live rows and quietly rewrite history you have already acted on in Relay.
-- What is kept here is what was true when you moved the money.
CREATE TABLE "ReconciliationPeriod" (
    "id"                  TEXT NOT NULL,
    -- Exclusive lower bound: the previous period's periodEnd. NULL on the first
    -- reconcile, which sweeps everything from the beginning.
    "periodStart"         TIMESTAMP(3),
    -- Inclusive upper bound. Everything settled at or before this is closed.
    "periodEnd"           TIMESTAMP(3) NOT NULL,

    "transactionCount"    INTEGER NOT NULL DEFAULT 0,
    "grossCollected"      DECIMAL(12,2) NOT NULL DEFAULT 0,

    -- The buckets. These must sum to grossCollected for card sales.
    "platformFee"         DECIMAL(12,2) NOT NULL DEFAULT 0,
    "salesTax"            DECIMAL(12,2) NOT NULL DEFAULT 0,
    "merchantHeld"        DECIMAL(12,2) NOT NULL DEFAULT 0,
    "merchantPaid"        DECIMAL(12,2) NOT NULL DEFAULT 0,
    "nonprofitPaid"       DECIMAL(12,2) NOT NULL DEFAULT 0,
    "cardCostRecovered"   DECIMAL(12,2) NOT NULL DEFAULT 0,
    "processorFeeActual"  DECIMAL(12,2) NOT NULL DEFAULT 0,

    -- Stripe's own available balance at the moment of closing, for the mesh.
    -- Null when Stripe could not be reached; the period still closes, because
    -- refusing to close on a transient API failure would strand the whole
    -- workflow.
    "stripeBalanceAtClose" DECIMAL(12,2),

    -- Whether the operator confirmed they made the Relay moves. A period can be
    -- closed without them (to stop the clock) and the transfers marked later.
    "relayTransfersDone"  BOOLEAN NOT NULL DEFAULT false,
    "relayNote"           TEXT,

    "closedByUserId"      TEXT NOT NULL,
    "closedAt"            TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReconciliationPeriod_pkey" PRIMARY KEY ("id")
);

-- Finding the latest closed period is the hot path: every pending calculation
-- starts by asking where the last one ended.
CREATE INDEX "ReconciliationPeriod_periodEnd_idx"
  ON "ReconciliationPeriod" ("periodEnd" DESC);

ALTER TABLE "ReconciliationPeriod"
  ADD CONSTRAINT "ReconciliationPeriod_closedByUserId_fkey"
  FOREIGN KEY ("closedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
