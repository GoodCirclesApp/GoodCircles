import crypto from 'crypto';
import { prisma } from '../lib/prisma';
import { logger } from '../utils/logger';

/**
 * Right-to-erasure, anonymise-in-place.
 *
 * Hard deletion is deliberately not available anywhere in this codebase. A
 * member's transactions, ledger entries and donation receipts have to survive —
 * a donation receipt may have been claimed on a tax return, and the CCV and
 * 1099-K obligations run for years. So erasure removes the identifiers and
 * leaves the financial rows standing, de-identified by virtue of the PII being
 * gone.
 *
 * This lives in a service rather than in the controller because there are two
 * callers — the member themselves and an administrator acting on a request that
 * arrived by email — and an erasure that scrubs different fields depending on
 * who asked is not an erasure. The guards and the audit trail differ by caller
 * and stay in the controllers; what gets scrubbed is decided exactly once, here.
 *
 * Scope note: scrubbing is not confined to the User row. The same address and
 * name are copied into other tables as mail is sent and sign-ins are recorded,
 * and an erasure that leaves those behind is one in name only.
 */

export interface ErasureResult {
  tombstoneEmail: string;
  /** Per-table counts, so the caller can record what was actually reached. */
  scrubbed: {
    waitlistEntries: number;
    emailRecipients: number;
    authEvents: number;
    resetTokens: number;
    verificationTokens: number;
    recoveryCodes: number;
  };
  /** Correspondence that exists but was deliberately NOT touched — see below. */
  retainedForReview: {
    inboundEmails: number;
  };
}

/** A tombstone that cannot collide and cannot receive mail. */
export function tombstoneFor(userId: string): string {
  return `deleted-${userId}@deleted.invalid`;
}

/**
 * Anonymise one account.
 *
 * Idempotent in effect but not in intent: callers should refuse an account that
 * is already anonymised rather than relying on a second run being harmless, so
 * that "already erased" is reported rather than silently repeated.
 */
export async function anonymizeAccount(userId: string): Promise<ErasureResult> {
  const existing = await prisma.user.findUnique({
    where: { id: userId },
    select: { email: true },
  });
  if (!existing) throw new Error('Account not found');

  const tombstoneEmail = tombstoneFor(userId);
  const previousEmail = existing.email;

  // A password hash and a TOTP secret are credentials belonging to a person who
  // has asked to be forgotten. The account is deactivated, so neither can be
  // used to sign in, but retaining them is still retaining their data. Replaced
  // with random bytes rather than a fixed string so no two erased accounts share
  // a hash and nothing can be recognised by its value.
  const deadHash = `erased:${crypto.randomBytes(32).toString('hex')}`;

  const result = await prisma.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: userId },
      data: {
        email: tombstoneEmail,
        firstName: 'Deleted',
        lastName: 'User',
        phone: null,
        address: null,
        isActive: false,
        passwordHash: deadHash,
        totpSecret: null,
        totpEnabledAt: null,
        // Stamped so every refresh token issued before now is refused.
        passwordChangedAt: new Date(),
      },
    });

    // Waitlist rows are not FK-linked to the user, so they are matched on the
    // address being erased and have to be scrubbed in the same breath.
    const waitlistEntries = previousEmail
      ? (await tx.waitlistEntry.updateMany({
          where: { email: previousEmail },
          data: {
            email: tombstoneEmail,
            firstName: null,
            zipCode: null,
            city: null,
            ipHash: null,
            verifyToken: null,
            utmSource: null,
            utmCampaign: null,
            referrer: null,
          },
        })).count
      : 0;

    // Every campaign email ever sent keeps its own copy of the address and the
    // name it was addressed to. The delivery history itself is worth keeping —
    // it is how a deliverability problem gets diagnosed — so the rows stay and
    // only the identifiers go.
    const emailRecipients = (await tx.emailRecipient.updateMany({
      where: { OR: [{ userId }, ...(previousEmail ? [{ emailAddress: previousEmail }] : [])] },
      data: { emailAddress: tombstoneEmail, toName: null },
    })).count;

    // The authentication log records the address tried and the IP it came from.
    // The event, its outcome and its timestamp are the security record and are
    // kept; who it was is removed. userId is left in place: it now points at an
    // anonymised row, so the log stays internally consistent without naming
    // anybody.
    const authEvents = (await tx.authEvent.updateMany({
      where: { OR: [{ userId }, ...(previousEmail ? [{ email: previousEmail }] : [])] },
      data: { email: tombstoneEmail, ipAddress: null, userAgent: null },
    })).count;

    // Unexpired tokens against an erased account are a loose end, not a record.
    const resetTokens = (await tx.passwordResetToken.deleteMany({ where: { userId } })).count;
    const verificationTokens = (await tx.emailVerificationToken.deleteMany({ where: { userId } })).count;
    const recoveryCodes = (await tx.totpRecoveryCode.deleteMany({ where: { userId } })).count;

    return {
      waitlistEntries,
      emailRecipients,
      authEvents,
      resetTokens,
      verificationTokens,
      recoveryCodes,
    };
  });

  // Inbound support mail is correspondence, not a profile field, and it is not
  // FK-linked to the account. Deleting it could destroy the record of a dispute
  // or a refund that the other side may later rely on, so it is counted and
  // reported for a human decision rather than scrubbed automatically. Whoever
  // handles the request decides; the count is what tells them there is anything
  // to decide about.
  const inboundEmails = previousEmail
    ? await prisma.inboundEmail.count({ where: { fromAddress: previousEmail } })
    : 0;

  logger.info('[erasure] account anonymized', { userId, ...result, inboundEmails });

  return { tombstoneEmail, scrubbed: result, retainedForReview: { inboundEmails } };
}

/** True when this account has already been through erasure. */
export async function isAlreadyAnonymized(userId: string): Promise<boolean> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { email: true },
  });
  return !!user && user.email === tombstoneFor(userId);
}
