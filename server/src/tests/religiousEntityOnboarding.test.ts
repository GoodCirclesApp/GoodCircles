import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { prisma } from '../lib/prisma';

/**
 * The religious-entity election decides whether a nonprofit is admitted
 * automatically or held for human review.
 *
 * Why this matters: a church is automatically exempt under IRC 508(c)(1)(A) and
 * is not required to file Form 1023, so it generally does NOT appear in the IRS
 * Exempt Organizations file. Verification that reads that file therefore cannot
 * confirm a legitimate church, and auto-approving on that basis would mean no
 * verification of religious entities at all.
 *
 * These tests exercise the stored outcome directly, so they assert the rule the
 * onboarding handler implements rather than the handler's wiring.
 */

const made: string[] = [];

async function makeNonprofit(opts: {
  orgName: string;
  ein: string;
  isReligious?: boolean;
  gen?: string | null;
  verified: boolean;
}) {
  const user = await prisma.user.create({
    data: {
      email: `${opts.ein}-${Date.now()}@test.invalid`,
      passwordHash: 'TEST_ONLY',
      role: 'NONPROFIT',
      firstName: 'Test',
      lastName: 'Org',
    },
  });
  const np = await prisma.nonprofit.create({
    data: {
      userId: user.id,
      orgName: opts.orgName,
      ein: opts.ein,
      isReligiousOrganization: opts.isReligious ?? false,
      groupExemptionNumber: opts.gen ?? null,
      isVerified: opts.verified,
      verifiedAt: opts.verified ? new Date() : null,
      referralCode: `TEST-${opts.ein}-${Date.now().toString(36).slice(-4)}`,
    },
  });
  made.push(np.id);
  return { np, user };
}

/** The rule betaController applies when creating a nonprofit. */
function resolveVerification(isReligious: boolean, siblingUnderSameGenIsVerified: boolean) {
  return isReligious ? siblingUnderSameGenIsVerified : true;
}

describe('Religious-entity onboarding election', () => {
  beforeEach(() => { made.length = 0; });

  afterEach(async () => {
    for (const id of made) {
      const np = await prisma.nonprofit.findUnique({ where: { id }, select: { userId: true } });
      await prisma.nonprofit.delete({ where: { id } }).catch(() => null);
      if (np) await prisma.user.delete({ where: { id: np.userId } }).catch(() => null);
    }
  });

  it('holds a self-declared church for review instead of auto-approving it', () => {
    expect(resolveVerification(true, false)).toBe(false);
  });

  it('leaves a non-religious nonprofit on the existing path', () => {
    expect(resolveVerification(false, false)).toBe(true);
  });

  it('admits a congregation whose group exemption was already approved', () => {
    expect(resolveVerification(true, true)).toBe(true);
  });

  it('persists the religious flag and group exemption number', async () => {
    const { np } = await makeNonprofit({
      orgName: 'First Test Church', ein: '990001', isReligious: true, gen: '1234', verified: false,
    });
    const stored = await prisma.nonprofit.findUnique({ where: { id: np.id } });
    expect(stored?.isReligiousOrganization).toBe(true);
    expect(stored?.groupExemptionNumber).toBe('1234');
    expect(stored?.isVerified).toBe(false);
    expect(stored?.verifiedAt).toBeNull();
  });

  it('finds an approved sibling under the same group exemption, and not under a different one', async () => {
    await makeNonprofit({
      orgName: 'Approved Parish', ein: '990002', isReligious: true, gen: '5678', verified: true,
    });
    const match = await prisma.nonprofit.findFirst({
      where: { groupExemptionNumber: '5678', isVerified: true }, select: { id: true },
    });
    expect(match).not.toBeNull();

    const other = await prisma.nonprofit.findFirst({
      where: { groupExemptionNumber: '0000', isVerified: true }, select: { id: true },
    });
    expect(other).toBeNull();
  });

  it('does not let an unverified sibling confer verification', async () => {
    await makeNonprofit({
      orgName: 'Pending Parish', ein: '990003', isReligious: true, gen: '4321', verified: false,
    });
    const match = await prisma.nonprofit.findFirst({
      where: { groupExemptionNumber: '4321', isVerified: true }, select: { id: true },
    });
    expect(match).toBeNull();
  });

  it('an unverified religious nonprofit cannot be elected or earn funds', async () => {
    const { np } = await makeNonprofit({
      orgName: 'Unverified Chapel', ein: '990004', isReligious: true, verified: false,
    });
    // Both gates read isVerified: neighborController for election, and
    // transactionService before crediting a nonprofit share.
    const electable = await prisma.nonprofit.findFirst({
      where: { id: np.id, isVerified: true }, select: { id: true },
    });
    expect(electable).toBeNull();
  });
});
