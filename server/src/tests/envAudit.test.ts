import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { auditEnv, auditEnvAtBoot } from '../utils/envAudit';

/**
 * The case this exists for: the production host had Stripe_Webhook_Secret
 * while the code reads STRIPE_WEBHOOK_SECRET. Present, plausible-looking in
 * the dashboard, and completely invisible to the process.
 */

const SNAPSHOT = { ...process.env };

const clearAll = () => {
  for (const k of Object.keys(process.env)) delete process.env[k];
};

beforeEach(() => clearAll());
afterEach(() => {
  clearAll();
  Object.assign(process.env, SNAPSHOT);
});

describe('auditEnv', () => {
  it('reports every critical variable when the environment is empty', () => {
    const names = auditEnv().filter((f) => f.severity === 'critical').map((f) => f.name);
    expect(names).toContain('STRIPE_WEBHOOK_SECRET');
    expect(names).toContain('JWT_SECRET');
    expect(names).toContain('DATABASE_URL');
  });

  it('identifies the wrong-capitalization near miss (the actual bug)', () => {
    process.env.Stripe_Webhook_Secret = 'whsec_realvalue';
    const f = auditEnv().find((x) => x.name === 'STRIPE_WEBHOOK_SECRET');
    expect(f).toBeDefined();
    expect(f!.nearMiss).toBe('Stripe_Webhook_Secret');
    expect(f!.severity).toBe('critical');
  });

  it('explains the consequence, so the log says why it matters', () => {
    const f = auditEnv().find((x) => x.name === 'STRIPE_WEBHOOK_SECRET');
    expect(f!.why).toMatch(/PENDING/);
  });

  it('matches a near miss that differs only by surrounding whitespace', () => {
    process.env['STRIPE_WEBHOOK_SECRET '] = 'whsec_padded';
    const f = auditEnv().find((x) => x.name === 'STRIPE_WEBHOOK_SECRET');
    expect(f!.nearMiss).toBe('STRIPE_WEBHOOK_SECRET ');
  });

  it('stays silent about a variable that is correctly set', () => {
    process.env.STRIPE_WEBHOOK_SECRET = 'whsec_ok';
    expect(auditEnv().some((f) => f.name === 'STRIPE_WEBHOOK_SECRET')).toBe(false);
  });

  it('treats an empty or whitespace-only value as not set', () => {
    process.env.STRIPE_WEBHOOK_SECRET = '   ';
    expect(auditEnv().some((f) => f.name === 'STRIPE_WEBHOOK_SECRET')).toBe(true);
  });

  it('separates recommended from critical', () => {
    const rec = auditEnv().filter((f) => f.severity === 'recommended').map((f) => f.name);
    expect(rec).toContain('SENTRY_DSN');
    expect(rec).toContain('EMAIL_PHYSICAL_ADDRESS');
    expect(rec).not.toContain('DATABASE_URL');
  });

  it('reports no near miss when nothing similar exists', () => {
    const f = auditEnv().find((x) => x.name === 'JWT_SECRET');
    expect(f!.nearMiss).toBeNull();
  });

  it('does not mistake a merely similar name for a near miss', () => {
    // JWT_REFRESH_SECRET must not be reported as a near miss for JWT_SECRET.
    process.env.JWT_REFRESH_SECRET = 'refresh';
    const f = auditEnv().find((x) => x.name === 'JWT_SECRET');
    expect(f!.nearMiss).toBeNull();
  });
});

describe('auditEnvAtBoot', () => {
  it('stays quiet outside production, where missing secrets are normal', () => {
    process.env.NODE_ENV = 'development';
    expect(auditEnvAtBoot()).toEqual([]);
  });

  it('audits in production', () => {
    process.env.NODE_ENV = 'production';
    expect(auditEnvAtBoot().length).toBeGreaterThan(0);
  });

  it('never throws — it must not be the thing that stops boot', () => {
    process.env.NODE_ENV = 'production';
    expect(() => auditEnvAtBoot()).not.toThrow();
  });

  it('returns nothing to report once everything is set', () => {
    process.env.NODE_ENV = 'production';
    for (const k of [
      'DATABASE_URL', 'JWT_SECRET', 'JWT_REFRESH_SECRET', 'STRIPE_SECRET_KEY',
      'STRIPE_WEBHOOK_SECRET', 'APP_URL', 'ALLOWED_ORIGINS', 'RESEND_API_KEY',
      'CRITICAL_ALERT_TO', 'SENTRY_DSN', 'EMAIL_PHYSICAL_ADDRESS', 'FIELD_ENCRYPTION_KEY',
    ]) process.env[k] = 'set';
    expect(auditEnvAtBoot()).toEqual([]);
  });
});
