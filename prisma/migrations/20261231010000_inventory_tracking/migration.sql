-- Merchant inventory tracking.
--
-- Additive only. Nothing is dropped, renamed or rewritten, and no existing row
-- changes meaning: every current product starts with tracking OFF, which behaves
-- exactly as it does today (no limit), and every past sale reads as quantity 1,
-- which is what every past sale was.

-- 1. Products: an optional stock count.
ALTER TABLE "ProductService"
  ADD COLUMN "sku"           TEXT,
  ADD COLUMN "trackStock"    BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "stockQuantity" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "lowStockAt"    INTEGER NOT NULL DEFAULT 3;

-- The database itself refuses a count below zero, so overselling is impossible
-- even if a future change to the app gets it wrong.
ALTER TABLE "ProductService"
  ADD CONSTRAINT "ProductService_stock_not_negative" CHECK ("stockQuantity" >= 0);

-- One merchant cannot use the same item code twice. Two merchants can.
CREATE UNIQUE INDEX "ProductService_merchantId_sku_key" ON "ProductService"("merchantId", "sku");

-- 2. Sales: how many were bought, and how many are currently set aside for it.
ALTER TABLE "Transaction"
  ADD COLUMN "quantity"  INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN "stockHeld" INTEGER NOT NULL DEFAULT 0;

-- 3. A history of every change to a count, so a merchant can see why it moved.
CREATE TABLE "StockMovement" (
  "id"               TEXT NOT NULL,
  "productServiceId" TEXT NOT NULL,
  "merchantId"       TEXT NOT NULL,
  "change"           INTEGER NOT NULL,
  "balanceAfter"     INTEGER NOT NULL,
  "reason"           TEXT NOT NULL,
  "transactionId"    TEXT,
  "note"             TEXT,
  "createdAt"        TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "StockMovement_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "StockMovement_productServiceId_createdAt_idx" ON "StockMovement"("productServiceId", "createdAt");
CREATE INDEX "StockMovement_merchantId_createdAt_idx" ON "StockMovement"("merchantId", "createdAt");
ALTER TABLE "StockMovement" ADD CONSTRAINT "StockMovement_productServiceId_fkey"
  FOREIGN KEY ("productServiceId") REFERENCES "ProductService"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "StockMovement" ADD CONSTRAINT "StockMovement_merchantId_fkey"
  FOREIGN KEY ("merchantId") REFERENCES "Merchant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- 4. Connection keys, so a merchant's own inventory system can send counts.
--    Only a one-way fingerprint of the key is stored, never the key.
CREATE TABLE "InventoryKey" (
  "id"         TEXT NOT NULL,
  "merchantId" TEXT NOT NULL,
  "label"      TEXT NOT NULL,
  "keyHash"    TEXT NOT NULL,
  "keyHint"    TEXT NOT NULL,
  "lastUsedAt" TIMESTAMP(3),
  "revokedAt"  TIMESTAMP(3),
  "createdAt"  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "InventoryKey_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "InventoryKey_keyHash_key" ON "InventoryKey"("keyHash");
CREATE INDEX "InventoryKey_merchantId_idx" ON "InventoryKey"("merchantId");
ALTER TABLE "InventoryKey" ADD CONSTRAINT "InventoryKey_merchantId_fkey"
  FOREIGN KEY ("merchantId") REFERENCES "Merchant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
