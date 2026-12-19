import crypto from 'crypto';
import { prisma } from '../lib/prisma';
import { logger } from '../utils/logger';
import { sendEmail } from './emailService';
import { wrap, heading, paragraph, button, FROM_ADDRESSES } from './emailLayoutService';

/**
 * emailVerificationService — confirms that whoever registered an address can
 * actually read mail sent to it.
 *
 * Nothing checked this before. Anyone could register with any address,
 * including one belonging to somebody else, and the platform would then send
 * that person receipts, payout notices and nonprofit designations for an
 * account they never opened.
 *
 * Same token discipline as password reset, and for the same reasons: 32 random
 * bytes, only the SHA-256 hash stored, single use, and issuing a new one
 * retires the outstanding ones so an older email cannot be replayed. The
 * expiry is longer — a day rather than an hour — because this link is not a
 * credential-recovery path and a member who opens it the next morning should
 * not be punished for it.
 *
 * WHAT THIS DOES NOT DO: it gates nothing. Verification is recorded on the
 * account and surfaced, but no route refuses an unverified member. Choosing
 * what verification should block — signing in at all, or buying and selling, or
 * nothing — changes who can do what on day one, so it is a decision for
 * Timothy rather than a default picked here. Once that is settled the gate is a
 * single condition against User.emailVerifiedAt.
 */

const TOKEN_BYTES = 32;
const TTL_MS = 24 * 60 * 60 * 1000; // one day

function hashToken(raw: string): string {
  return crypto.createHash('sha256').update(raw).digest('hex');
}

function appUrl(): string {
  return (process.env.APP_URL || 'https://app.goodcircles.org').replace(/\/+$/, '');
}

/**
 * Issue a link and email it.
 *
 * Returns whether the mail was accepted, for the caller's logging only — never
 * for a response body. Registration must not fail because an email bounced, and
 * resend must not report whether the address is deliverable.
 */
export async function sendVerification(userId: string): Promise<boolean> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, email: true, firstName: true, emailVerifiedAt: true, isActive: true },
  });

  if (!user || !user.isActive) return false;
  if (user.emailVerifiedAt) {
    logger.info('[EmailVerification] already verified; nothing sent', { userId });
    return false;
  }

  // Retire anything outstanding, so only the newest link works.
  await prisma.emailVerificationToken
    .updateMany({ where: { userId, usedAt: null }, data: { usedAt: new Date() } })
    .catch(() => null);

  const raw = crypto.randomBytes(TOKEN_BYTES).toString('hex');
  await prisma.emailVerificationToken.create({
    data: { userId, tokenHash: hashToken(raw), expiresAt: new Date(Date.now() + TTL_MS) },
  });

  const link = `${appUrl()}/verify-email?token=${raw}`;
  const greeting = user.firstName ? `Hello ${user.firstName},` : 'Hello,';

  const body = [
    heading('Confirm your email address'),
    paragraph(
      `${greeting} an account was created on Good Circles with this address. Confirming it ` +
        'lets us be sure that receipts, payout notices and anything else we send actually ' +
        'reach you.',
    ),
    button('Confirm this address', link, 'solid'),
    paragraph('This link works once and expires in 24 hours.'),
    paragraph(
      '<strong>If you did not create this account</strong>, do not confirm it. Reply to this ' +
        'message and we will remove it.',
    ),
    paragraph(
      '<span style="color:#888;font-size:12px;">If the button does not work, copy this ' +
        `address into your browser:<br><span style="word-break:break-all;">${link}</span></span>`,
    ),
  ].join('');

  const sent = await sendEmail({
    to: user.email,
    toName: user.firstName || '',
    subject: 'Confirm your Good Circles email address',
    html: wrap({ body, footerVariant: 'TRANSACTIONAL' }),
    from: FROM_ADDRESSES.transactional,
  });

  if (!sent) {
    logger.error('[EmailVerification] token created but the email failed to send', { userId });
  }
  return sent;
}

export type VerifyOutcome =
  | { ok: true; alreadyVerified: boolean }
  | { ok: false; reason: 'INVALID' | 'EXPIRED' | 'USED' | 'WRITE_FAILED' };

/** Spend a link and mark the address confirmed. */
export async function consumeVerification(raw: string): Promise<VerifyOutcome> {
  if (!raw || typeof raw !== 'string') return { ok: false, reason: 'INVALID' };

  const row = await prisma.emailVerificationToken.findUnique({
    where: { tokenHash: hashToken(raw) },
    select: {
      id: true,
      userId: true,
      usedAt: true,
      expiresAt: true,
      user: { select: { emailVerifiedAt: true, isActive: true } },
    },
  });

  if (!row) return { ok: false, reason: 'INVALID' };
  if (!row.user?.isActive) return { ok: false, reason: 'INVALID' };

  // Someone clicking the same link twice, or following it after confirming from
  // another device, should land on success rather than an error. The address is
  // confirmed either way, which is the thing they were trying to achieve.
  if (row.user.emailVerifiedAt) return { ok: true, alreadyVerified: true };

  if (row.usedAt) return { ok: false, reason: 'USED' };
  if (row.expiresAt.getTime() <= Date.now()) return { ok: false, reason: 'EXPIRED' };

  const now = new Date();
  try {
    await prisma.$transaction([
      prisma.emailVerificationToken.updateMany({
        where: { id: row.id, usedAt: null },
        data: { usedAt: now },
      }),
      prisma.user.update({ where: { id: row.userId }, data: { emailVerifiedAt: now } }),
    ]);
  } catch (err: any) {
    logger.error('[EmailVerification] transaction failed; address NOT confirmed', {
      userId: row.userId,
      detail: String(err?.message ?? err),
    });
    return { ok: false, reason: 'WRITE_FAILED' };
  }

  logger.info('[EmailVerification] address confirmed', { userId: row.userId });
  return { ok: true, alreadyVerified: false };
}
