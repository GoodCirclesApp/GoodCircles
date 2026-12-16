-- Per-account login throttling, and one-time normalisation of stored addresses.
--
-- Addresses were stored exactly as typed, so "Tim@x.com" and "tim@x.com" were two
-- different accounts and a member who registered with capitals had to reproduce
-- them to sign in. Every lookup is lowercased from here on, so the existing rows
-- are lowercased once to match.
--
-- If two rows differ only by case, the unique index rejects this UPDATE and the
-- migration fails loudly rather than silently merging two people's accounts.
-- That is the intended behaviour: it needs a human, not a default.
ALTER TABLE "User" ADD COLUMN "failedLoginAttempts" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "User" ADD COLUMN "lockedUntil" TIMESTAMP(3);

UPDATE "User" SET "email" = LOWER("email") WHERE "email" <> LOWER("email");
