/**
 * Boot-time production environment audit.
 *
 * Written after a real near-miss: the production host had
 * `Stripe_Webhook_Secret` set, while the code reads
 * `process.env.STRIPE_WEBHOOK_SECRET`. Environment variables are
 * case-sensitive on Linux, so the value was present, looked correct in the
 * dashboard, and was invisible to the application. The webhook handler
 * correctly failed closed -- meaning every Stripe payment webhook would have
 * been rejected with a 503, every Transaction would have stayed PENDING
 * forever, and every nonprofit share would have gone uncredited while
 * customers were still charged.
 *
 * A missing secret is loud. A misspelled one is silent. This module makes the
 * second case as loud as the first by checking, for every variable the app
 * needs, whether some OTHER key differs from it only by capitalization or
 * surrounding whitespace.
 *
 * Deliberately NON-FATAL, matching config.ts: this must never be the thing
 * that takes the server down. It logs at error level so the problem is
 * unmissable in the deploy log.
 */

import { logger } from './logger';

/** Missing these in production causes silent money or auth failures. */
const CRITICAL: Array<{ name: string; why: string }> = [
  { name: 'DATABASE_URL', why: 'no database connection' },
  { name: 'JWT_SECRET', why: 'falls back to a dev default; sessions become forgeable' },
  { name: 'JWT_REFRESH_SECRET', why: 'falls back to a dev default; refresh tokens become forgeable' },
  { name: 'STRIPE_SECRET_KEY', why: 'no checkout can be created' },
  {
    name: 'STRIPE_WEBHOOK_SECRET',
    why: 'every Stripe webhook is rejected, so paid transactions stay PENDING forever and nonprofit shares are never credited',
  },
  { name: 'APP_URL', why: 'checkout success/cancel links and email links point at the wrong host' },
];

/** Degrades a feature, but does not break the money path. */
const RECOMMENDED: Array<{ name: string; why: string }> = [
  { name: 'ALLOWED_ORIGINS', why: 'CORS falls back to its default allow-list' },
  { name: 'RESEND_API_KEY', why: 'no transactional email is delivered' },
  { name: 'CRITICAL_ALERT_TO', why: 'money-path alerts go to the built-in fallback recipient' },
  { name: 'SENTRY_DSN', why: 'no error tracking' },
  { name: 'EMAIL_PHYSICAL_ADDRESS', why: 'marketing sends stay blocked by the CAN-SPAM pre-flight' },
  { name: 'FIELD_ENCRYPTION_KEY', why: 'tax identifiers cannot be stored (needed once the tax migration lands)' },
];

/**
 * Find an env key that differs from `name` only by case or padding --
 * the mistake that is otherwise undetectable from inside the process.
 */
function findNearMiss(name: string): string | null {
  const target = name.trim().toLowerCase();
  for (const key of Object.keys(process.env)) {
    if (key === name) continue;
    if (key.trim().toLowerCase() === target) return key;
  }
  return null;
}

export type EnvAuditFinding = {
  name: string;
  severity: 'critical' | 'recommended';
  why: string;
  /** Set when a differently-capitalized key exists: almost always the real cause. */
  nearMiss: string | null;
};

/** Pure, testable core. Returns what is wrong without logging or exiting. */
export function auditEnv(): EnvAuditFinding[] {
  const findings: EnvAuditFinding[] = [];
  const check = (list: typeof CRITICAL, severity: 'critical' | 'recommended') => {
    for (const { name, why } of list) {
      const value = process.env[name];
      if (value !== undefined && value.trim() !== '') continue;
      findings.push({ name, severity, why, nearMiss: findNearMiss(name) });
    }
  };
  check(CRITICAL, 'critical');
  check(RECOMMENDED, 'recommended');
  return findings;
}

/**
 * Run the audit and log it. Only logs in production: a developer missing
 * STRIPE_WEBHOOK_SECRET locally is normal and should not be shouted at.
 */
export function auditEnvAtBoot(): EnvAuditFinding[] {
  if (process.env.NODE_ENV !== 'production') return [];

  const findings = auditEnv();
  if (findings.length === 0) {
    logger.info('[envAudit] all expected environment variables are present');
    return findings;
  }

  for (const f of findings) {
    const line = f.nearMiss
      ? `[envAudit] ${f.name} is NOT SET, but "${f.nearMiss}" is. Environment variable names are case-sensitive — rename it to exactly ${f.name}. Consequence: ${f.why}.`
      : `[envAudit] ${f.name} is not set. Consequence: ${f.why}.`;
    if (f.severity === 'critical') logger.error(line, { variable: f.name, nearMiss: f.nearMiss });
    else logger.warn(line, { variable: f.name, nearMiss: f.nearMiss });
  }

  const criticals = findings.filter((f) => f.severity === 'critical');
  if (criticals.length > 0) {
    logger.error(
      `[envAudit] ${criticals.length} CRITICAL environment variable(s) missing in production: ${criticals
        .map((f) => f.name)
        .join(', ')}. The server is starting anyway, but these paths will fail.`,
      { criticals: criticals.map((f) => f.name) }
    );
  }
  return findings;
}
