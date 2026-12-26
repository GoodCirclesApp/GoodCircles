-- Authentication audit log.
--
-- Purely additive: one new table, its indexes, and one foreign key. No existing
-- table is altered and no existing row is touched, so this cannot fail partway
-- and leave the schema half-changed. Migrations run on boot here, so that
-- property matters more than usual.
--
-- userId is nullable and ON DELETE SET NULL: a sign-in attempt on an address
-- with no account must still be recorded, and deleting a user must not erase
-- the history of what happened to their account.

CREATE TABLE "AuthEvent" (
    "id" TEXT NOT NULL,
    "userId" TEXT,
    "email" TEXT,
    "event" TEXT NOT NULL,
    "succeeded" BOOLEAN NOT NULL DEFAULT true,
    "reason" TEXT,
    "ipAddress" TEXT,
    "userAgent" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuthEvent_pkey" PRIMARY KEY ("id")
);

-- "everything that happened to this account" — the access-review question.
CREATE INDEX "AuthEvent_userId_createdAt_idx" ON "AuthEvent"("userId", "createdAt");

-- "everything tried against this address" — works for attempts with no account,
-- which is where a credential-stuffing run shows up first.
CREATE INDEX "AuthEvent_email_createdAt_idx" ON "AuthEvent"("email", "createdAt");

-- "every lockout last week" — the monitoring question.
CREATE INDEX "AuthEvent_event_createdAt_idx" ON "AuthEvent"("event", "createdAt");

-- Plain date order, which is what the 12-month retention prune scans.
CREATE INDEX "AuthEvent_createdAt_idx" ON "AuthEvent"("createdAt");

ALTER TABLE "AuthEvent"
  ADD CONSTRAINT "AuthEvent_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;
