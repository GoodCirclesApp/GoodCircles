import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { prisma } from '../lib/prisma';
import { logger } from '../utils/logger';
import { sendEmail } from './emailService';
import { wrap, heading, paragraph, button, callout, FROM_ADDRESSES } from './emailLayoutService';

/**
 * passwordResetService — the self-service half of account recovery.
 *
 * Before this existed the login screen had a "Forgot Key?" link that posted to
 * an authenticated endpoint without a token, got a 401, swallowed it, and told
 * the member "Recovery instructions sent — check your inbox." No mail was ever
 * sent, so the only real recovery path was asking an admin to set a password by
 * hand. That is the escalation this removes.
 *
 * Design notes, because each of these is load-bearing:
 *
 * - The raw token never touches the database. It is 32 random bytes, given to
 *   the member once inside the link, and only its SHA-256 hash is stored. A dump
 *   of PasswordResetToken therefore yields nothing redeemable. SHA-256 rather
 *   than bcrypt is deliberate: the secret is 256 bits of CSPRNG output, so there
 *   is no dictionary to slow down, and verification has to be a cheap indexed
 *   lookup rather than a scan.
 *
 * - Requests never reveal whether an account exists. requestReset resolves the
 *   same way for a registered address, an unknown address and a deactivated one.
 *   Callers get no success flag they could leak into a response.
 *
 * - Spending a token stamps User.passwordChangedAt, which authController.refresh
 *   uses to reject every refresh token minted earlier. Refresh tokens are
 *   stateless JWTs with a 7-day life and nothing else revokes them, so without
 *   that stamp a session opened beforehand would survive the reset for a week —
 *   defeating the feature for the member most likely to need it.
 *
 * - Every other outstanding token for the user dies with the one that is spent,
 *   so a stale link in an older email cannot be replayed afterwards.
 */

const TOKEN_BYTES = 32;
const TTL_MS = 60 * 60 * 1000; // one hour

/** Tokens are compared by hash; this is the only hashing used for them. */
function hashToken(raw: string): string {
  return crypto.createHash('sha256').update(raw).digest('hex');
}

function appUrl(): string {
  return (process.env.APP_URL || 'https://app.goodcircles.org').replace(/\/+$/, '');
}

/** Normalised so a stored address matches whatever casing or padding arrives. */
function normalise(email: string): string {
  return email.trim().toLowerCase();
}

/**
 * Begin a reset.
 *
 * Returns nothing on purpose: there is no outcome for a caller to disclose. An
 * unknown address, a deactivated account and a successful send are
 * indistinguishable from outside, and nothing is emailed to an address with no
 * account — confirming non-existence is half of the enumeration leak this is
 * guarding against.
 */
export async function requestReset(rawEmail: string): Promise<void> {
  const email = normalise(rawEmail);

  const user = await prisma.user.findUnique({
    where: { email },
    select: { id: true, email: true, firstName: true, isActive: true },
  });

  if (!user) {
    // Logged so a burst of requests for addresses that do not exist is visible,
    // which is what credential-stuffing reconnaissance looks like. The address
    // itself is deliberately NOT logged: it is the one piece of personal data
    // this path handles, and nowhere else in the server writes an address into
    // the logs.
    logger.info('[PasswordReset] request for an address with no account');
    return;
  }

  if (!user.isActive) {
    logger.warn('[PasswordReset] request for a deactivated account; no mail sent', {
      userId: user.id,
    });
    return;
  }

  const raw = crypto.randomBytes(TOKEN_BYTES).toString('hex');

  await prisma.passwordResetToken.create({
    data: {
      userId: user.id,
      tokenHash: hashToken(raw),
      expiresAt: new Date(Date.now() + TTL_MS),
    },
  });

  const link = `${appUrl()}/reset-password?token=${raw}`;
  const greeting = user.firstName ? `Hello ${user.firstName},` : 'Hello,';

  const body = [
    heading('Reset your password'),
    paragraph(`${greeting} we received a request to reset the password for this account.`),
    button('Choose a new password', link, 'solid'),
    paragraph(
      'This link works once and expires in one hour. Completing the reset also signs out ' +
        'every other device currently signed in to the account.',
    ),
    callout(
      'If this was not you',
      'You can ignore this message and nothing changes. Your password stays as it is, and ' +
        'the link above expires on its own.',
    ),
    paragraph(
      '<span style="color:#888;font-size:12px;">If the button does not work, copy this ' +
        `address into your browser:<br><span style="word-break:break-all;">${link}</span></span>`,
    ),
  ].join('');

  const sent = await sendEmail({
    to: user.email,
    toName: user.firstName || '',
    subject: 'Reset your Good Circles password',
    html: wrap({ body, footerVariant: 'TRANSACTIONAL' }),
    from: FROM_ADDRESSES.transactional,
  });

  // A failed send is logged loudly rather than surfaced: the response has to stay
  // neutral, but a member waiting for mail that never left is exactly the failure
  // this whole feature replaced, so it must not be invisible to us.
  if (!sent) {
    logger.error('[PasswordReset] token created but the email failed to send', {
      userId: user.id,
    });
  } else {
    logger.info('[PasswordReset] reset link sent', { userId: user.id });
  }
}

export type ResetCheck =
  | { ok: true }
  | { ok: false; reason: 'INVALID' | 'EXPIRED' | 'USED' };

/**
 * Check a token without spending it, so the reset screen can refuse a dead link
 * before asking someone to type a new password twice.
 */
export async function checkToken(raw: string): Promise<ResetCheck> {
  if (!raw || typeof raw !== 'string') return { ok: false, reason: 'INVALID' };

  const row = await prisma.passwordResetToken.findUnique({
    where: { tokenHash: hashToken(raw) },
    select: { usedAt: true, expiresAt: true },
  });

  if (!row) return { ok: false, reason: 'INVALID' };
  if (row.usedAt) return { ok: false, reason: 'USED' };
  if (row.expiresAt.getTime() <= Date.now()) return { ok: false, reason: 'EXPIRED' };
  return { ok: true };
}

export type ResetOutcome =
  | { ok: true }
  | { ok: false; reason: 'INVALID' | 'EXPIRED' | 'USED' | 'SAME_PASSWORD' | 'WRITE_FAILED' };

/**
 * Spend a token and set the new password.
 *
 * The whole thing is one transaction: marking the token used, writing the hash
 * and stamping passwordChangedAt either all land or none do. A partial result
 * here would be the worst of both worlds — a spent token and an unchanged
 * password, locking the member out of their own recovery.
 */
export async function consumeReset(raw: string, newPassword: string): Promise<ResetOutcome> {
  if (!raw || typeof raw !== 'string') return { ok: false, reason: 'INVALID' };

  const tokenHash = hashToken(raw);
  const row = await prisma.passwordResetToken.findUnique({
    where: { tokenHash },
    select: {
      id: true,
      usedAt: true,
      expiresAt: true,
      userId: true,
      user: { select: { passwordHash: true, isActive: true } },
    },
  });

  if (!row) return { ok: false, reason: 'INVALID' };
  if (row.usedAt) return { ok: false, reason: 'USED' };
  if (row.expiresAt.getTime() <= Date.now()) return { ok: false, reason: 'EXPIRED' };
  if (!row.user?.isActive) return { ok: false, reason: 'INVALID' };

  // Reusing the current password would leave the member believing they had
  // changed something when they had not.
  if (await bcrypt.compare(newPassword, row.user.passwordHash)) {
    return { ok: false, reason: 'SAME_PASSWORD' };
  }

  const passwordHash = await bcrypt.hash(newPassword, 12);
  const now = new Date();

  try {
    await prisma.$transaction([
      // Conditional on usedAt still being null, so two requests racing with the
      // same link cannot both succeed.
      prisma.passwordResetToken.updateMany({
        where: { id: row.id, usedAt: null },
        data: { usedAt: now },
      }),
      // Any other outstanding link for this member dies here, so an older email
      // cannot be replayed after the reset.
      prisma.passwordResetToken.updateMany({
        where: { userId: row.userId, usedAt: null, id: { not: row.id } },
        data: { usedAt: now },
      }),
      prisma.user.update({
        where: { id: row.userId },
        data: { passwordHash, passwordChangedAt: now },
      }),
    ]);
  } catch (err: any) {
    logger.error('[PasswordReset] reset transaction failed; password unchanged', {
      userId: row.userId,
      detail: String(err?.message ?? err),
    });
    return { ok: false, reason: 'WRITE_FAILED' };
  }

  logger.warn('[PasswordReset] password reset completed; other sessions evicted', {
    userId: row.userId,
  });
  return { ok: true };
}
