import { prisma } from '../lib/prisma';
import { logger } from '../utils/logger';
import { IrsVerificationService } from './irsVerificationService';

/**
 * The single decision on whether a nonprofit registration is verified,
 * held for review, or refused.
 *
 * Why this exists as a service rather than inline logic: there are TWO
 * registration handlers (authController.register and betaController.betaRegister)
 * and they had drifted badly. authController checked the IRS Exempt
 * Organizations file; betaRegister — the handler the live signup UI posts to —
 * set isVerified: true unconditionally with the comment "Auto-verified for
 * beta". So the verification the product claims was not happening on the path
 * real users took. One function, two callers, no room to diverge again.
 *
 * An unverified nonprofit can neither be elected by a neighbour
 * (neighborController) nor earn a nonprofit share (transactionService), so this
 * decision is the gate that makes "we verify the organizations you fund" true.
 */

export type VerificationPath =
  | 'IRS_MATCH'                  // found in the IRS file, not revoked
  | 'GROUP_EXEMPTION'            // inherited from an already-approved denomination
  | 'PENDING_NOT_FOUND'          // absent from the file — held for review
  | 'PENDING_REVOKED_RELIGIOUS'  // listed revoked, but religious: review, not refusal
  | 'PENDING_NO_EIN'             // no EIN supplied
  | 'PENDING_NO_IRS_DATA'        // our IRS table is empty — cannot verify anything
  | 'REFUSED_REVOKED';           // listed revoked and not religious

export interface NonprofitVerificationInput {
  ein?: string | null;
  orgName?: string | null;
  isReligiousOrganization?: boolean;
  groupExemptionNumber?: string | null;
}

export interface NonprofitVerificationDecision {
  verified: boolean;
  /** True when registration must be refused outright. */
  refused: boolean;
  /** Message to show the applicant when refused. */
  refusalMessage?: string;
  /** Explanation for the applicant and for the admin review queue. */
  note: string;
  path: VerificationPath;
}

const REFUSAL_MESSAGE =
  "Registration refused: this organization's IRS tax-exempt status is listed as revoked. " +
  'If you believe this is an error, contact admin@goodcircles.org with your EIN assignment ' +
  'letter and we will review it.';

export async function decideNonprofitVerification(
  input: NonprofitVerificationInput,
): Promise<NonprofitVerificationDecision> {
  const isReligious = input.isReligiousOrganization === true;
  const ein = (input.ein ?? '').trim();
  const gen = (input.groupExemptionNumber ?? '').trim();

  // Group exemption is checked first for religious applicants, because a
  // denomination already approved by an admin is stronger evidence than the
  // absence we expect to find in the IRS file.
  if (isReligious && gen) {
    const sibling = await prisma.nonprofit.findFirst({
      where: { groupExemptionNumber: gen, isVerified: true },
      select: { id: true, orgName: true },
    });
    if (sibling) {
      logger.info('nonprofit verified via approved group exemption', { gen, orgName: input.orgName });
      return {
        verified: true,
        refused: false,
        path: 'GROUP_EXEMPTION',
        note:
          `Verified via group exemption ${gen}, already approved for ${sibling.orgName}. ` +
          'The parent body was checked when that approval was made.',
      };
    }
  }

  if (!ein) {
    return {
      verified: false,
      refused: false,
      path: 'PENDING_NO_EIN',
      note: 'No EIN supplied, so nothing could be checked. Held for manual review.',
    };
  }

  const irs = await IrsVerificationService.checkNonprofit(ein);

  if (irs.isRevoked) {
    if (!isReligious) {
      return { verified: false, refused: true, refusalMessage: REFUSAL_MESSAGE, path: 'REFUSED_REVOKED', note: irs.note };
    }
    // Do not refuse a congregation on a filing-code artefact. The IRS notes
    // that churches sometimes appear on the Auto-Revocation list because their
    // records classify them as another type of organization that did have a
    // filing requirement.
    logger.warn('religious applicant listed as revoked — held for review, not refused', {
      ein, orgName: input.orgName,
    });
    return {
      verified: false,
      refused: false,
      path: 'PENDING_REVOKED_RELIGIOUS',
      note:
        'Listed as revoked in IRS records. For a religious organization this is frequently a ' +
        'classification artefact rather than an actual revocation. Held for manual review; ' +
        'request the EIN assignment letter and governing documents before deciding.',
    };
  }

  if (irs.verified) {
    return { verified: true, refused: false, path: 'IRS_MATCH', note: irs.note };
  }

  // Not found. Distinguish "this EIN is absent" from "we hold no IRS data at
  // all" — the second means verification is not functioning, and quietly
  // pending every applicant would hide a broken sync.
  const anyIrsData = await prisma.irsNonprofitRecord.findFirst({ select: { ein: true } });
  if (!anyIrsData) {
    logger.error('IRS record table is EMPTY — no nonprofit can be verified; run a sync', {
      ein, orgName: input.orgName,
    });
    return {
      verified: false,
      refused: false,
      path: 'PENDING_NO_IRS_DATA',
      note:
        'Could not verify: the IRS Exempt Organizations table on this platform is empty, so no ' +
        'lookup is possible. This is a platform problem, not a problem with your organization. ' +
        'Held for manual review and flagged to the administrator.',
    };
  }

  if (isReligious) {
    return {
      verified: false,
      refused: false,
      path: 'PENDING_NOT_FOUND',
      note:
        'Not found in IRS records. For a religious organization this is expected: churches are ' +
        'automatically exempt under IRC 508(c)(1)(A) and need not file Form 1023, so most are ' +
        'absent from the Exempt Organizations file. Held for manual review.',
    };
  }

  return {
    verified: false,
    refused: false,
    path: 'PENDING_NOT_FOUND',
    note: `${irs.note} Held for manual review.`,
  };
}
