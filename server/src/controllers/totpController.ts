import { Response } from 'express';
import { z } from 'zod';
import { AuthRequest } from '../middleware/authMiddleware';
import { prisma } from '../lib/prisma';
import { logger } from '../utils/logger';
import { writeAuditLog } from './adminController';
import { recordAuthEvent } from '../services/authEventService';
import {
  beginEnrolment,
  confirmEnrolment,
  disableTotp,
  consumeSecondFactor,
  totpStatus,
  TotpNotConfigured,
} from '../services/totpService';

/**
 * Self-service two-factor setup for an administrator.
 *
 * Every handler here acts on req.user.id and nothing else — an administrator can
 * only ever enrol or disable their OWN second factor. There is deliberately no
 * route for turning on, or off, someone else's: being able to disable another
 * administrator's 2FA is the capability an attacker wants most, and support can
 * already deactivate an account if someone is genuinely locked out.
 */

export const getStatus = async (req: AuthRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });
  try {
    res.json(await totpStatus(req.user.id));
  } catch (err: any) {
    res.status(500).json({ error: err.message, message: err.message });
  }
};

export const begin = async (req: AuthRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const me = await prisma.user.findUnique({
      where: { id: req.user.id },
      select: { email: true, totpEnabledAt: true },
    });
    if (!me) return res.status(404).json({ error: 'User not found', message: 'User not found' });
    if (me.totpEnabledAt) {
      const msg = 'Two-factor authentication is already on. Turn it off first if you want to re-enrol.';
      return res.status(409).json({ error: msg, message: msg });
    }

    const started = await beginEnrolment(req.user.id, me.email);
    // The secret and the QR are returned ONCE, to the account they belong to,
    // and are never logged.
    res.json({ otpauthUri: started.otpauthUri, qrDataUrl: started.qrDataUrl, secret: started.secret });
  } catch (err: any) {
    if (err instanceof TotpNotConfigured) {
      const msg = 'Two-factor authentication needs FIELD_ENCRYPTION_KEY set in Railway before a secret can be stored safely.';
      return res.status(503).json({ error: msg, message: msg });
    }
    logger.error('[TOTP] enrolment could not be started', { detail: String(err?.message ?? err) });
    res.status(500).json({ error: err.message, message: err.message });
  }
};

export const confirm = async (req: AuthRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });
  const schema = z.object({ code: z.string().min(6) });
  try {
    const { code } = schema.parse(req.body);
    const result = await confirmEnrolment(req.user.id, code);
    if (!result.ok) return res.status(400).json({ error: result.reason, message: result.reason });

    await writeAuditLog(req.user.id, 'TOTP_ENABLED', req.user.id);
    await recordAuthEvent({
      event: 'ROLE_CHANGED', userId: req.user.id, req,
      reason: 'two-factor authentication enabled on this account',
    });

    // Shown once. They are stored as hashes, so there is nothing to show again.
    res.json({ enabled: true, recoveryCodes: result.recoveryCodes });
  } catch (err: any) {
    if (err instanceof z.ZodError) {
      const msg = 'Enter the 6-digit code from your authenticator.';
      return res.status(400).json({ error: msg, message: msg });
    }
    res.status(500).json({ error: err.message, message: err.message });
  }
};

/**
 * Turning it off requires a current code.
 *
 * Without that, anyone holding a live session could simply remove the protection
 * — which makes a stolen token as good as a stolen phone and leaves the control
 * worth nothing.
 */
export const disable = async (req: AuthRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });
  const schema = z.object({ code: z.string().min(6) });
  try {
    const { code } = schema.parse(req.body);

    const status = await totpStatus(req.user.id);
    if (!status.enabled) {
      const msg = 'Two-factor authentication is not on for this account.';
      return res.status(409).json({ error: msg, message: msg });
    }

    const factor = await consumeSecondFactor(req.user.id, code);
    if (!factor.ok) {
      const msg = 'That code is not right, so two-factor authentication has been left on.';
      return res.status(400).json({ error: msg, message: msg });
    }

    await disableTotp(req.user.id);
    await writeAuditLog(req.user.id, 'TOTP_DISABLED', req.user.id);
    await recordAuthEvent({
      event: 'ROLE_CHANGED', userId: req.user.id, req,
      reason: 'two-factor authentication disabled on this account',
    });
    res.json({ enabled: false });
  } catch (err: any) {
    if (err instanceof z.ZodError) {
      const msg = 'Enter a 6-digit code, or one of your recovery codes.';
      return res.status(400).json({ error: msg, message: msg });
    }
    res.status(500).json({ error: err.message, message: err.message });
  }
};
