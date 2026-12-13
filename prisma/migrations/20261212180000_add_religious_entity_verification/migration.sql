-- Route religious entities to a verification standard they can actually meet.
--
-- Churches are automatically tax exempt under IRC 508(c)(1)(A) and need not file
-- Form 1023, so most never appear in the IRS Exempt Organizations file that
-- registration checks against. Mississippi likewise exempts bona fide religious
-- organizations from Secretary of State charity registration, so they are absent
-- from the state register too. Both absences are by the design of those
-- registries, not errors — so an EIN lookup can never confirm them.
--
-- Additive and defaulted. Existing rows keep their current behaviour exactly.
ALTER TABLE "Nonprofit" ADD COLUMN "isReligiousOrganization" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Nonprofit" ADD COLUMN "groupExemptionNumber" TEXT;
ALTER TABLE "Nonprofit" ADD COLUMN "parentOrganizationEin" TEXT;
