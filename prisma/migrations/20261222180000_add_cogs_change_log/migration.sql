-- CreateTable
CREATE TABLE "CogsChangeLog" (
    "id" TEXT NOT NULL,
    "listingId" TEXT NOT NULL,
    "merchantId" TEXT NOT NULL,
    "previousCogs" DECIMAL(10,2) NOT NULL,
    "newCogs" DECIMAL(10,2) NOT NULL,
    "priceAtChange" DECIMAL(10,2) NOT NULL,
    "changedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CogsChangeLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CogsChangeLog_listingId_changedAt_idx" ON "CogsChangeLog"("listingId", "changedAt");

-- CreateIndex
CREATE INDEX "CogsChangeLog_merchantId_changedAt_idx" ON "CogsChangeLog"("merchantId", "changedAt");

-- AddForeignKey
ALTER TABLE "CogsChangeLog" ADD CONSTRAINT "CogsChangeLog_listingId_fkey" FOREIGN KEY ("listingId") REFERENCES "ProductService"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CogsChangeLog" ADD CONSTRAINT "CogsChangeLog_merchantId_fkey" FOREIGN KEY ("merchantId") REFERENCES "Merchant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
