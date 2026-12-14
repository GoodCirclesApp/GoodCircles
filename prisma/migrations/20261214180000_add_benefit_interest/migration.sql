-- Indicative benefit demand from merchants, used only to total up how many
-- policies a carrier would be quoting for. Not an enrolment: nothing reads this
-- table to grant coverage, and no BenefitEnrollment is created from it.

-- CreateTable
CREATE TABLE "BenefitInterest" (
    "id" TEXT NOT NULL,
    "merchantId" TEXT NOT NULL,
    "policyCount" INTEGER NOT NULL,
    "categories" TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BenefitInterest_pkey" PRIMARY KEY ("id")
);

-- CreateIndex: one response per merchant, editable rather than append-only
CREATE UNIQUE INDEX "BenefitInterest_merchantId_key" ON "BenefitInterest"("merchantId");

-- AddForeignKey
ALTER TABLE "BenefitInterest" ADD CONSTRAINT "BenefitInterest_merchantId_fkey"
  FOREIGN KEY ("merchantId") REFERENCES "Merchant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
