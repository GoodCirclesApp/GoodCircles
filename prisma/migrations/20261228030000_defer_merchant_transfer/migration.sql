-- Hold the merchant's share in the PLATFORM balance for the return window and
-- transfer it afterwards, instead of transferring at once and trying to claw it
-- back when a buyer returns something.
--
-- The payout hold this replaces is proven inert. A fully onboarded test merchant
-- configured with delay_days = 7 received a transfer whose balance transaction
-- came back available_on the SAME DAY it was created. Stripe's delay_days
-- governs direct and on_behalf_of charges; Good Circles uses separate charges
-- and transfers, which the setting does not reach.
--
-- One nullable column and one partial index. No existing row is rewritten, and
-- transactions already paid out keep a NULL that the sweep ignores.
ALTER TABLE "Transaction"
  ADD COLUMN "merchantTransferDueAt" TIMESTAMP(3);

-- Only rows still awaiting a merchant transfer are ever scanned.
CREATE INDEX "Transaction_merchantTransferDueAt_idx"
  ON "Transaction" ("merchantTransferDueAt")
  WHERE "merchantTransferId" IS NULL;
