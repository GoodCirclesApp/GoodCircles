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

/**
 * Expected shape of a secret, where the issuer defines one.
 *
 * Presence is not usability. This audit originally only asked whether a
 * variable was set, so it reported "zero criticals" on a production host whose
 * Stripe keys were placeholders -- the single most reassuring-and-wrong thing
 * it could have said. A value that cannot possibly work should be as loud as a
 * missing one.
 */
const SHAPES: Record<string, { prefixes: string[]; what: string }> = {
  STRIPE_SECRET_KEY: {
    // rk_ covers restricted keys, which are legitimate here.
    prefixes: ['sk_live_', 'sk_test_', 'rk_live_', 'rk_test_'],
    what: 'a Stripe secret key',
  },
  STRIPE_WEBHOOK_SECRET: { prefixes: ['whsec_'], what: 'a Stripe webhook signing secret' },
  RESEND_API_KEY: { prefixes: ['re_'], what: 'a Resend API key' },
};

/**
 * Substrings that can only be a value nobody replaced. Kept deliberately
 * narrow: a FALSE "unusable" warning about a working key is worse than
 * silence, because it trains the operator to ignore this audit. Generic words
 * like "example" and "none" are excluded here -- "https://app.example.org" is
 * a perfectly real hostname -- and handled by exact match below instead.
 */
const PLACEHOLDER_SUBSTRINGS = [
  'placeholder', 'changeme', 'change_me', 'your_key', 'yourkey',
  'your-key', 'todo', 'dummy', 'replace_me', 'replaceme', 'notset',
];

/** Values that are placeholders when they are the WHOLE value, not a part. */
const PLACEHOLDER_EXACT = [
  'example', 'none', 'null', 'nil', 'xxx', 'xxxx', 'test', 'test_key',
  'set', 'unset', 'string', 'value', 'secret', 'key', 'tbd', 'todo', 'n/a',
];

function looksLikePlaceholder(value: string): boolean {
  const v = value.trim().toLowerCase();
  if (PLACEHOLDER_EXACT.includes(v)) return true;
  if (PLACEHOLDER_SUBSTRINGS.some((h) => v.includes(h))) return true;
  // A secret of only a few characters is not a secret.
  if (v.length < 8) return true;
  return false;
}

/**
 * Judge a value that IS set. Returns a complaint, or null when it looks usable.
 * Deliberately conservative: it only reports what the issuer's own documented
 * prefix makes unambiguous, so it can never block a legitimate key it has
 * simply never seen.
 */
function shapeComplaint(name: string, value: string): string | null {
  // Placeholder first: when the value is literally "placeholder" or
  // "changeme", saying so is far more actionable than complaining that it
  // lacks a sk_live_ prefix. Both are true; only one tells the operator what
  // they actually did.
  if (looksLikePlaceholder(value)) {
    return 'is set to what looks like a placeholder rather than a real value';
  }
  const shape = SHAPES[name];
  if (shape && !shape.prefixes.some((pre) => value.startsWith(pre))) {
    return `is set but does not look like ${shape.what} (expected it to start with ${shape.prefixes.join(' or ')})`;
  }
  return null;
}

export type EnvAuditFinding = {
  name: string;
  severity: 'critical' | 'recommended';
  why: string;
  /** Set when a differently-capitalized key exists: almost always the real cause. */
  nearMiss: string | null;
  /**
   * Set when the variable IS present but its value cannot work -- a
   * placeholder, or the wrong shape for the issuer. Distinguished from a
   * missing value because the fix is different: replace it, not add it.
   */
  unusable?: string;
};

/** Pure, testable core. Returns what is wrong without logging or exiting. */
export function auditEnv(): EnvAuditFinding[] {
  const findings: EnvAuditFinding[] = [];
  const check = (list: typeof CRITICAL, severity: 'critical' | 'recommended') => {
    for (const { name, why } of list) {
      const value = process.env[name];
      if (value === undefined || value.trim() === '') {
        findings.push({ name, severity, why, nearMiss: findNearMiss(name) });
        continue;
      }
      // Present, but is it real? A placeholder satisfies a presence check and
      // fails every actual call.
      const complaint = shapeComplaint(name, value.trim());
      if (complaint) {
        findings.push({ name, severity, why, nearMiss: null, unusable: complaint });
      }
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
    const line = f.unusable
      ? `[envAudit] ${f.name} ${f.unusable}. Consequence: ${f.why}.`
      : f.nearMiss
      ? `[envAudit] ${f.name} is NOT SET, but "${f.nearMiss}" is. Environment variable names are case-sensitive — rename it to exactly ${f.name}. Consequence: ${f.why}.`
      : `[envAudit] ${f.name} is not set. Consequence: ${f.why}.`;
    if (f.severity === 'critical') logger.error(line, { variable: f.name, nearMiss: f.nearMiss });
    else logger.warn(line, { variable: f.name, nearMiss: f.nearMiss });
  }

  const criticals = findings.filter((f) => f.severity === 'critical');
  if (criticals.length > 0) {
    logger.error(
      `[envAudit] ${criticals.length} CRITICAL environment variable(s) missing or unusable in production: ${criticals
        .map((f) => f.name)
        .join(', ')}. The server is starting anyway, but these paths will fail.`,
      { criticals: criticals.map((f) => f.name) }
    );
  }
  return findings;
}
