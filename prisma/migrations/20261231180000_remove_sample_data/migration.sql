-- Remove the sample data left over from development. No table is changed.
--
-- Everything here came from the old seed-beta.ts, seed-nonprofits.ts and "load
-- demo data" scripts (deleted 8 December). The scripts went; what they had
-- already written did not. Two invented fundraisers claiming $12,450 and $8,200
-- raised, and six invented Amazon products, were still public.
--
-- Each record is matched by its exact id or by the exact address the script used,
-- and accounts only if created before June 2026, so a real organisation that
-- later joins with one of those addresses is not touched. Anything a real record
-- refers to is switched off instead of deleted, so this cannot fail the release.

-- 1. The two invented projects.
UPDATE "CommunityInitiative" SET "isActive" = false, "currentFunding" = 0
WHERE "id" IN ('fb632e19-426b-468b-9c74-92369728414d', '6c5021c8-a926-451d-93b0-c88a99c890ef');

DELETE FROM "CommunityInitiative" i
WHERE i."id" IN ('fb632e19-426b-468b-9c74-92369728414d', '6c5021c8-a926-451d-93b0-c88a99c890ef')
  AND NOT EXISTS (SELECT 1 FROM "Transaction" t WHERE t."waivedToInitiativeId" = i."id")
  AND NOT EXISTS (SELECT 1 FROM "FundDeployment" d WHERE d."recipientInitiativeId" = i."id");

-- 2. The six invented products.
CREATE TEMP TABLE _sample_listing ON COMMIT DROP AS
SELECT "id" FROM "AffiliateListing" WHERE "id" IN (
  '08a91494-f23d-419e-9570-acf2a893f6e8', '3bfc579a-bee6-4c0d-9280-95b1da7d66b0',
  '459147e8-accb-4751-8cb6-27ce28040a2d', '464a56bd-cd13-404d-916b-720831f71ef8',
  '568dad5f-c2b9-40a8-9723-b36c6c34276f', 'e257cac9-aabc-402b-a28b-f8e9bf678c68');
UPDATE "AffiliateListing" SET "isActive" = false WHERE "id" IN (SELECT "id" FROM _sample_listing);
DELETE FROM _sample_listing WHERE "id" IN (SELECT "listingId" FROM "AffiliateConversion");
DELETE FROM "AffiliateClick" WHERE "listingId" IN (SELECT "id" FROM _sample_listing);
DELETE FROM "AffiliateListing" WHERE "id" IN (SELECT "id" FROM _sample_listing);

-- 3. The invented members, all of whom shared one password.
DO $$
DECLARE
  u RECORD;
  removed INT := 0;
  switched_off INT := 0;
BEGIN
  FOR u IN
    SELECT "id" FROM "User"
    WHERE "createdAt" < '2026-06-01' AND "role" NOT IN ('PLATFORM', 'PLATFORM_VIEWER')
      AND ("email" LIKE '%@beta.test' OR "email" LIKE '%@demo.goodcircles.ms' OR "email" IN (
        'contact@localfoodbank.org', 'info@youthscholars.org', 'team@greencleanup.org',
        'marco@theharvesttable.com', 'lisa@fixitlocal.com', 'david@justicelaw.com',
        'sarah@farmfreshco.com', 'alex@tutorzone.com', 'info@communityfoodbank.org',
        'info@youthempowerment.org', 'info@greencityfund.org', 'info@neighborhoodarts.org',
        'info@housingforward.org'))
  LOOP
    BEGIN
      DELETE FROM "ProductService" WHERE "merchantId" IN (SELECT "id" FROM "Merchant" WHERE "userId" = u."id");
      DELETE FROM "Wallet" WHERE "userId" = u."id";
      DELETE FROM "Merchant" WHERE "userId" = u."id";
      DELETE FROM "Nonprofit" WHERE "userId" = u."id";
      DELETE FROM "User" WHERE "id" = u."id";
      removed := removed + 1;
    EXCEPTION WHEN foreign_key_violation THEN
      UPDATE "ProductService" SET "isActive" = false WHERE "merchantId" IN (SELECT "id" FROM "Merchant" WHERE "userId" = u."id");
      UPDATE "Merchant" SET "isVerified" = false WHERE "userId" = u."id";
      UPDATE "Nonprofit" SET "isVerified" = false WHERE "userId" = u."id";
      UPDATE "User" SET "isActive" = false WHERE "id" = u."id";
      switched_off := switched_off + 1;
    END;
  END LOOP;
  -- Counts only, never names: this goes to the database's own log.
  RAISE LOG 'sample data: % invented members removed, % switched off', removed, switched_off;
  RAISE LOG 'sample data: left are % neighbors, % merchants, % nonprofits, % other accounts, % listings, % projects, % partner products, % sales, % CDFI partners, % municipal partners, % proposals',
    (SELECT count(*) FROM "User" WHERE "role" = 'NEIGHBOR'), (SELECT count(*) FROM "User" WHERE "role" = 'MERCHANT'),
    (SELECT count(*) FROM "User" WHERE "role" = 'NONPROFIT'), (SELECT count(*) FROM "User" WHERE "role" NOT IN ('NEIGHBOR','MERCHANT','NONPROFIT')),
    (SELECT count(*) FROM "ProductService"), (SELECT count(*) FROM "CommunityInitiative"), (SELECT count(*) FROM "AffiliateListing"),
    (SELECT count(*) FROM "Transaction"), (SELECT count(*) FROM "CDFIPartner"), (SELECT count(*) FROM "MunicipalPartner"),
    (SELECT count(*) FROM "GovernanceProposal");
END $$;
