import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { prisma } from '../lib/prisma';
import { decideNonprofitVerification } from '../services/nonprofitVerificationService';

/**
 * decideNonprofitVerification is the single gate deciding whether a nonprofit
 * is verified, held for review, or refused. Both registration handlers call it.
 *
 * It exists because they had diverged: authController checked the IRS Exempt
 * Organizations file while betaRegister — the handler the signup UI actually
 * posted to — set isVerified: true unconditionally. These tests pin the real
 * decisions, against a real database, so that cannot recur silently.
 *
 * An unverified nonprofit can neither be elected by a neighbour nor earn a
 * nonprofit share, so these outcomes are the teeth behind the claim that the
 * organizations people fund are checked.
 */

const EIN_GOOD = '990010001';
const EIN_REVOKED = '990010002';
const EIN_ABSENT = '990010003';
const createdNonprofits: string[] = [];

async function makeVerifiedNonprofit(orgName: string, ein: string, gen: string) {
  const user = await prisma.user.create({
    data: { email: `${ein}-${Date.now()}@test.invalid`, passwordHash: 'TEST_ONLY', role: 'NONPROFIT', firstName: 'T', lastName: 'O' },
  });
  const np = await prisma.nonprofit.create({
    data: {
      userId: user.id, orgName, ein,
      isReligiousOrganization: true, groupExemptionNumber: gen,
      isVerified: true, verifiedAt: new Date(),
      referralCode: `TEST-${ein}-${Date.now().toString(36).slice(-4)}`,
    },
  });
  createdNonprofits.push(np.id);
  return np;
}

describe('Nonprofit verification decision', () => {
  it('reports a platform fault, not an applicant fault, when no IRS data is loaded', async () => {
    // Must run before any record is seeded. Quietly pending everyone would
    // hide a broken sync, so this branch is called out explicitly.
    await prisma.irsNonprofitRecord.deleteMany();
    const d = await decideNonprofitVerification({ ein: EIN_ABSENT, orgName: 'Anywhere Charity' });
    expect(d.path).toBe('PENDING_NO_IRS_DATA');
    expect(d.verified).toBe(false);
    expect(d.refused).toBe(false);
    expect(d.note).toMatch(/platform problem/i);
  });

  describe('with the IRS file loaded', () => {
    beforeAll(async () => {
      await prisma.irsNonprofitRecord.createMany({
        data: [
          { ein: EIN_GOOD, legalName: 'Real Charity Inc', isRevoked: false, deductibilityCode: '1' },
          { ein: EIN_REVOKED, legalName: 'Lapsed Charity Inc', isRevoked: true, revokedDate: new Date('2024-05-15') },
        ],
        skipDuplicates: true,
      });
    });

    afterAll(async () => {
      for (const id of createdNonprofits) {
        const np = await prisma.nonprofit.findUnique({ where: { id }, select: { userId: true } });
        await prisma.nonprofit.delete({ where: { id } }).catch(() => null);
        if (np) await prisma.user.delete({ where: { id: np.userId } }).catch(() => null);
      }
      await prisma.irsNonprofitRecord.deleteMany({ where: { ein: { in: [EIN_GOOD, EIN_REVOKED] } } });
    });

    it('verifies an organization present in the IRS file', async () => {
      const d = await decideNonprofitVerification({ ein: EIN_GOOD, orgName: 'Real Charity Inc' });
      expect(d.verified).toBe(true);
      expect(d.path).toBe('IRS_MATCH');
      expect(d.refused).toBe(false);
    });

    it('holds an organization absent from the file for review, rather than approving it', async () => {
      // This is the behaviour betaRegister did not have: absence used to mean
      // isVerified: true.
      const d = await decideNonprofitVerification({ ein: EIN_ABSENT, orgName: 'Unknown Charity' });
      expect(d.verified).toBe(false);
      expect(d.refused).toBe(false);
      expect(d.path).toBe('PENDING_NOT_FOUND');
    });

    it('refuses a revoked organization', async () => {
      const d = await decideNonprofitVerification({ ein: EIN_REVOKED, orgName: 'Lapsed Charity Inc' });
      expect(d.refused).toBe(true);
      expect(d.verified).toBe(false);
      expect(d.path).toBe('REFUSED_REVOKED');
      expect(d.refusalMessage).toMatch(/revoked/i);
    });

    it('holds a revoked RELIGIOUS applicant for review instead of refusing it', async () => {
      // IRS records misclassify some churches as a type that did have a filing
      // requirement, so revocation there is often an artefact.
      const d = await decideNonprofitVerification({
        ein: EIN_REVOKED, orgName: 'Grace Chapel', isReligiousOrganization: true,
      });
      expect(d.refused).toBe(false);
      expect(d.verified).toBe(false);
      expect(d.path).toBe('PENDING_REVOKED_RELIGIOUS');
      expect(d.note).toMatch(/classification artefact/i);
    });

    it('explains that absence is expected for a church', async () => {
      const d = await decideNonprofitVerification({
        ein: EIN_ABSENT, orgName: 'Hope Fellowship', isReligiousOrganization: true,
      });
      expect(d.verified).toBe(false);
      expect(d.path).toBe('PENDING_NOT_FOUND');
      expect(d.note).toMatch(/508\(c\)\(1\)\(A\)|automatically exempt/i);
    });

    it('inherits verification from an already-approved group exemption', async () => {
      await makeVerifiedNonprofit('First Parish', '990010010', 'GEN777');
      const d = await decideNonprofitVerification({
        ein: EIN_ABSENT, orgName: 'Second Parish',
        isReligiousOrganization: true, groupExemptionNumber: 'GEN777',
      });
      expect(d.verified).toBe(true);
      expect(d.path).toBe('GROUP_EXEMPTION');
    });

    it('does not inherit from an unapproved group exemption', async () => {
      const d = await decideNonprofitVerification({
        ein: EIN_ABSENT, orgName: 'Third Parish',
        isReligiousOrganization: true, groupExemptionNumber: 'GEN-NOT-APPROVED',
      });
      expect(d.verified).toBe(false);
    });

    it('does not let a non-religious applicant use the group-exemption path', async () => {
      const d = await decideNonprofitVerification({
        ein: EIN_ABSENT, orgName: 'Secular Org', groupExemptionNumber: 'GEN777',
      });
      expect(d.verified).toBe(false);
      expect(d.path).toBe('PENDING_NOT_FOUND');
    });

    it('holds an applicant that supplied no EIN', async () => {
      const d = await decideNonprofitVerification({ orgName: 'No EIN Org' });
      expect(d.verified).toBe(false);
      expect(d.path).toBe('PENDING_NO_EIN');
    });
  });
});
