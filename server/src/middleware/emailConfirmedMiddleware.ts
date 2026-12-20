import { Response, NextFunction } from 'express';
import { prisma } from '../lib/prisma';
import { logger } from '../utils/logger';
import { AuthRequest } from './authMiddleware';

/**
 * requireConfirmedEmail — blocks publishing, buying and selling until the member
 * has followed the link in their confirmation email.
 *
 * Deliberately NOT named requireVerified: that middleware already exists and
 * means something else entirely — whether an organisation has been approved by
 * an admin. The two are independent, and a route can need both.
 *
 * A database read per guarded request is accepted here. The access token is a
 * stateless JWT that says nothing about confirmation, and these are
 * low-frequency money-path actions rather than page loads, so correctness is
 * worth more than the round trip. Reading it live also means confirming takes
 * effect immediately rather than when the current token expires.
 *
 * The response names the address and says exactly what to do, because a 403
 * that only says "not confirmed" leaves someone stuck with no next step.
 */
export const requireConfirmedEmail = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });

  try {
    const user = await prisma.user.findUnique({
      where: { id: req.user.id },
      select: { email: true, emailVerifiedAt: true },
    });

    if (!user) return res.status(401).json({ error: 'Unauthorized' });

    if (!user.emailVerifiedAt) {
      logger.info('[EmailConfirmation] action blocked pending confirmation', {
        userId: req.user.id,
        path: req.path,
      });
      return res.status(403).json({
        error:
          `Confirm your email address first. We sent a link to ${user.email} — follow it and ` +
          'this will work straight away. If it has expired, ask for a new one from your ' +
          'account settings.',
        reason: 'EMAIL_NOT_CONFIRMED',
      });
    }

    next();
  } catch (err: any) {
    // Fails closed. These guard publishing and money movement, so a database
    // wobble must not become an open door — but it is logged at error, because
    // a member blocked by an outage has done nothing wrong.
    logger.error('[EmailConfirmation] check failed; refusing the action', {
      userId: req.user.id,
      detail: String(err?.message ?? err),
    });
    return res.status(503).json({
      error: 'We could not check your account just now. Please try again in a moment.',
      reason: 'CONFIRMATION_CHECK_FAILED',
    });
  }
};
