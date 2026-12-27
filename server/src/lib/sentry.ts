import * as Sentry from '@sentry/node';
import { logger } from '../utils/logger';

/**
 * Error reporting.
 *
 * `ErrorLogService` already records 5xx failures to the database, and the Admin
 * Portal has an Error Monitor screen that reads them. That is a PULL: it tells
 * you what broke only once you think to go and look. The incident runbook names
 * this as a gap — the plan assumes somebody finds out something is wrong, and
 * until now nothing did the telling.
 *
 * Sentry is the push half. Both are kept: the database record is the one that
 * survives if Sentry is unreachable or the quota runs out, and it is the one an
 * auditor can read without a third-party account.
 *
 * DISABLED UNLESS SENTRY_DSN IS SET, so development, tests and CI send nothing
 * and nobody has to remember to turn it off.
 */

let enabled = false;

/** Header and body fields that must never leave the building. */
const SENSITIVE_KEYS = [
  'password', 'newpassword', 'currentpassword', 'confirmpassword',
  'token', 'refreshtoken', 'accesstoken', 'totpcode', 'totpsecret',
  'code', 'secret', 'apikey', 'authorization', 'cookie',
  'taxid', 'ein', 'ssn', 'routingnumber', 'accountnumber',
  'cardnumber', 'cvc', 'recoverycode',
];

/** Exported for tests: this is the guarantee, so it gets asserted, not assumed. */
export function scrub(value: any, depth = 0): any {
  if (depth > 6 || value == null) return value;
  if (Array.isArray(value)) return value.map(v => scrub(v, depth + 1));
  if (typeof value !== 'object') return value;
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(value)) {
    out[k] = SENSITIVE_KEYS.includes(k.toLowerCase().replace(/[-_]/g, ''))
      ? '[redacted]'
      : scrub(v, depth + 1);
  }
  return out;
}

export function initSentry(): void {
  const dsn = process.env.SENTRY_DSN;
  if (!dsn) {
    logger.info('[Sentry] SENTRY_DSN not set — error reporting is off');
    return;
  }

  Sentry.init({
    dsn,
    environment: process.env.NODE_ENV || 'development',
    // Keep a low trace rate: this is error reporting, not an APM rollout, and
    // the free tier is finite.
    tracesSampleRate: 0.1,
    // PII is off by default in SDK v11 (the old `sendDefaultPii` flag is gone),
    // so nothing opts us in. The scrubbing below is the part that is actually
    // load-bearing: this app holds member addresses and encrypted tax
    // identifiers, and an error report is not a reason to make a copy of
    // someone's data somewhere new. If a future SDK adds an opt-in, it stays off.
    beforeSend(event) {
      if (event.request) {
        delete event.request.cookies;
        delete (event.request as any).data;
        if (event.request.headers) event.request.headers = scrub(event.request.headers);
        // A query string can carry a reset token or a verification code.
        if (event.request.query_string) event.request.query_string = '[redacted]';
      }
      // Identify by id and role only — never email or name.
      if (event.user) {
        event.user = { id: event.user.id, ...(event.user.role ? { role: event.user.role } : {}) };
      }
      if (event.extra) event.extra = scrub(event.extra);
      return event;
    },
  });

  enabled = true;
  logger.info('[Sentry] error reporting active', { environment: process.env.NODE_ENV });
}

/**
 * Report a server failure. Safe to call when Sentry is off — it does nothing.
 * Never throws: a failure to report an error must not become a second error.
 */
export function captureServerError(
  err: unknown,
  context: { requestId?: string; route?: string; statusCode?: number; userId?: string; userRole?: string },
): void {
  if (!enabled) return;
  try {
    Sentry.withScope(scope => {
      if (context.userId) scope.setUser({ id: context.userId, ...(context.userRole ? { role: context.userRole } : {}) });
      if (context.route) scope.setTag('route', context.route);
      if (context.statusCode) scope.setTag('status_code', String(context.statusCode));
      if (context.requestId) scope.setTag('request_id', context.requestId);
      Sentry.captureException(err);
    });
  } catch (reportingFailure) {
    logger.warn('[Sentry] could not report an error', {
      detail: String((reportingFailure as any)?.message ?? reportingFailure),
    });
  }
}

export const sentryEnabled = () => enabled;
export { Sentry };
