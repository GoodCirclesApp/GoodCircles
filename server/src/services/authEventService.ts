import type { Request } from 'express';
import { prisma } from '../lib/prisma';
import { logger } from '../utils/logger';

/**
 * Durable record of authentication activity.
 *
 * Before this, sign-ins and refusals went to the application log as console
 * lines. Railway rotates those away and nobody can query them, so "who signed in
 * to this account, and when" had no answer — which is the first question asked
 * after any suspected compromise, and the one an access review exists to settle.
 *
 * Writes are BEST EFFORT and never throw. An audit row that cannot be written
 * must not stop a member signing in: the alternative is that a full disk or a
 * locked table locks every member out of the platform, which trades a missing
 * log line for an outage. A failed write is logged loudly instead.
 */

export type AuthEventName =
  | 'SIGN_IN'
  | 'SIGN_IN_FAILED'
  | 'SIGN_IN_REFUSED'
  | 'ACCOUNT_LOCKED'
  | 'PASSWORD_CHANGED'
  | 'PASSWORD_RESET_REQUESTED'
  | 'PASSWORD_RESET_COMPLETED'
  | 'ROLE_CHANGED'
  | 'EMAIL_CHANGED'
  | 'CONFIRMATION_RESENT';

/** User agents are attacker-controlled and unbounded; keep a usable prefix. */
const UA_MAX = 400;

function clientIp(req?: Request): string | undefined {
  if (!req) return undefined;
  // Matches how the election and waitlist controllers already read it.
  const raw = (req.ip ?? req.socket?.remoteAddress ?? '').replace('::ffff:', '');
  return raw || undefined;
}

function clientAgent(req?: Request): string | undefined {
  const ua = req?.headers?.['user-agent'];
  if (typeof ua !== 'string' || !ua) return undefined;
  return ua.slice(0, UA_MAX);
}

export interface RecordAuthEventOptions {
  event: AuthEventName;
  userId?: string | null;
  email?: string | null;
  succeeded?: boolean;
  /** Why something was refused, in words. NEVER a password, token or secret. */
  reason?: string | null;
  req?: Request;
}

export async function recordAuthEvent(opts: RecordAuthEventOptions): Promise<void> {
  try {
    await prisma.authEvent.create({
      data: {
        event: opts.event,
        userId: opts.userId ?? null,
        email: opts.email ? opts.email.trim().toLowerCase() : null,
        succeeded: opts.succeeded ?? true,
        reason: opts.reason ?? null,
        ipAddress: clientIp(opts.req),
        userAgent: clientAgent(opts.req),
      },
    });
  } catch (err: any) {
    logger.error('[AuthEvent] could not be recorded', {
      event: opts.event,
      detail: String(err?.message ?? err),
    });
  }
}
