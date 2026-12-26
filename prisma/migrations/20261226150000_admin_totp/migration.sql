-- Two-factor authentication for administrator accounts.
--
-- Additive and inert. Three nullable columns on "User" and one new table; no
-- existing row changes and no default is backfilled, so every account keeps
-- working exactly as it does now. Migrations run on boot here, so a migration
-- that cannot half-apply matters.
--
-- Nothing is enforced by this migration. A second factor applies to an account
-- only once "totpEnabledAt" is set, and that is only set after a live code has
-- been verified — so shipping this changes no one's sign-in until they choose
-- to enrol, and a mistyped or unscanned secret cannot lock anyone out.

ALTER TABLE "User" ADD COLUMN "totpSecret" TEXT;
ALTER TABLE "User" ADD COLUMN "totpEnabledAt" TIMESTAMP(3);

CREATE TABLE "TotpRecoveryCode" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TotpRecoveryCode_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "TotpRecoveryCode_userId_idx" ON "TotpRecoveryCode"("userId");

-- Cascade, not SET NULL: a recovery code is meaningless without the account it
-- unlocks, and leaving orphans behind would be leaving usable secrets behind.
ALTER TABLE "TotpRecoveryCode"
  ADD CONSTRAINT "TotpRecoveryCode_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
