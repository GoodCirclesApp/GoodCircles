import { Request, Response } from 'express';
import { z } from 'zod';
import { logger } from '../utils/logger';
import { requestReset, checkToken, consumeReset } from '../services/passwordResetService';

/**
 * passwordResetController — HTTP surface for self-service recovery.
 *
 * The neutral acknowledgement below is the whole point of the endpoint, so it is
 * written once and returned on every path through forgotPassword: a registered
 * address, an unknown one, a deactivated account, and an internal failure all
 * produce the same bytes. Anything that varied by outcome would let someone
 * enumerate which addresses hold accounts.
 */

const NEUTRAL =
  'If an account exists for that address, a reset link is on its way. The link works ' +
  'once and expires in one hour.';

export const forgotPassword = async (req: Request, res: Response) => {
  const schema = z.object({
    email: z.string().trim().email('Enter a valid email address.'),
  });

  let email: string;
  try {
    ({ email } = schema.parse(req.body));
  } catch (err: any) {
    if (err instanceof z.ZodError) {
      // A malformed address is the one thing worth saying plainly: it reveals
      // nothing about accounts, and silently accepting a typo would leave
      // someone waiting for mail that was never going to arrive.
      return res.status(400).json({ error: err.issues[0]?.message ?? 'Invalid request.' });
    }
    return res.status(400).json({ error: 'Invalid request.' });
  }

  try {
    await requestReset(email);
  } catch (err: any) {
    // Swallowed deliberately. The member sees the same acknowledgement either
    // way, but we do not: an internal failure here means somebody is locked out
    // and waiting, so it is logged at error.
    logger.error('[PasswordReset] request failed internally', {
      detail: String(err?.message ?? err),
    });
  }

  return res.json({ ok: true, message: NEUTRAL });
};

const REASONS: Record<string, string> = {
  INVALID: 'This reset link is not valid. Request a new one from the sign-in screen.',
  EXPIRED: 'This reset link has expired. Request a new one from the sign-in screen.',
  USED: 'This reset link has already been used. Request a new one from the sign-in screen.',
  SAME_PASSWORD: 'That is already your password. Choose a different one.',
  WRITE_FAILED:
    'Something went wrong saving the new password, and it has NOT been changed. ' +
    'Please request a new link and try again.',
};

/**
 * Check a link without spending it, so the reset screen can refuse a dead token
 * before asking someone to type a new password twice.
 */
export const validateResetToken = async (req: Request, res: Response) => {
  const token = typeof req.query.token === 'string' ? req.query.token : '';
  const result = await checkToken(token);
  if (result.ok) return res.json({ ok: true });
  return res.status(400).json({ ok: false, reason: result.reason, error: REASONS[result.reason] });
};

export const resetPassword = async (req: Request, res: Response) => {
  const schema = z.object({
    token: z.string().min(1, 'This reset link is not valid.'),
    // Matches the signed-in change-password endpoint rather than the 8 used at
    // signup: setting a password deliberately is the right moment to ask for a
    // little more.
    password: z.string().min(10, 'Use at least 10 characters.'),
  });

  try {
    const { token, password } = schema.parse(req.body);
    const result = await consumeReset(token, password);

    if (!result.ok) {
      const status = result.reason === 'WRITE_FAILED' ? 500 : 400;
      return res.status(status).json({ error: REASONS[result.reason], reason: result.reason });
    }

    return res.json({
      success: true,
      note:
        'Your password is set. Any other device signed in to this account has been signed ' +
        'out. Sign in with your new password.',
    });
  } catch (err: any) {
    if (err instanceof z.ZodError) {
      return res.status(400).json({ error: err.issues[0]?.message ?? 'Invalid request.' });
    }
    logger.error('[PasswordReset] reset failed internally', {
      detail: String(err?.message ?? err),
    });
    return res.status(500).json({
      error: 'Something went wrong, and your password has NOT been changed. Please try again.',
    });
  }
};
