import { Request, Response } from 'express';
import { z } from 'zod';
import { logger } from '../utils/logger';
import { prisma } from '../lib/prisma';
import { AuthRequest } from '../middleware/authMiddleware';
import { sendVerification, consumeVerification } from '../services/emailVerificationService';

const REASONS: Record<string, string> = {
  INVALID: 'This confirmation link is not valid. Sign in and request a new one.',
  EXPIRED: 'This confirmation link has expired. Sign in and request a new one.',
  USED: 'This confirmation link has already been used. Sign in and request a new one.',
  WRITE_FAILED:
    'Something went wrong and your address has NOT been confirmed. Please request a new link.',
};

/** Follow the link from the confirmation email. Unauthenticated: the token is the proof. */
export const verifyEmail = async (req: Request, res: Response) => {
  const token = typeof req.query.token === 'string' ? req.query.token : '';
  const result = await consumeVerification(token);

  if (!result.ok) {
    const status = result.reason === 'WRITE_FAILED' ? 500 : 400;
    return res.status(status).json({ error: REASONS[result.reason], reason: result.reason });
  }

  return res.json({
    success: true,
    alreadyVerified: result.alreadyVerified,
    note: result.alreadyVerified
      ? 'This address was already confirmed. Nothing further is needed.'
      : 'Thank you — your email address is confirmed.',
  });
};

/**
 * Ask for another link. Requires a signed-in member on purpose: an
 * unauthenticated resend endpoint taking an address is an open invitation to
 * use the platform as a mailer, and it would answer differently depending on
 * whether the address existed.
 */
export const resendVerification = async (req: AuthRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });

  try {
    const user = await prisma.user.findUnique({
      where: { id: req.user.id },
      select: { emailVerifiedAt: true },
    });
    if (!user) return res.status(404).json({ error: 'Account not found' });
    if (user.emailVerifiedAt) {
      return res.json({ ok: true, alreadyVerified: true, message: 'Your address is already confirmed.' });
    }

    await sendVerification(req.user.id);
    // Deliberately does not report whether the send succeeded: a bounce is not
    // something the member can act on, and the log is where we look.
    return res.json({
      ok: true,
      alreadyVerified: false,
      message: 'A new confirmation link is on its way. It expires in 24 hours.',
    });
  } catch (err: any) {
    logger.error('[EmailVerification] resend failed internally', {
      detail: String(err?.message ?? err),
    });
    return res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
};

/** Lets the signed-in app show whether confirmation is outstanding. */
export const verificationStatus = async (req: AuthRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });
  const user = await prisma.user.findUnique({
    where: { id: req.user.id },
    select: { emailVerifiedAt: true },
  });
  if (!user) return res.status(404).json({ error: 'Account not found' });
  return res.json({ verified: !!user.emailVerifiedAt, verifiedAt: user.emailVerifiedAt });
};

// Kept for symmetry with the reset controller's schema use; the token arrives as
// a query parameter above, so there is no body to validate on verifyEmail.
export const _schemas = { token: z.string().min(1) };
