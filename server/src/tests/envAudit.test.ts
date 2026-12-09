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
    // Realistic values: the audit now judges usability, so a 3-character
    // stand-in like 'set' is correctly rejected as a non-secret.
    Object.assign(process.env, {
      DATABASE_URL: 'postgresql://user:pass@host:5432/db',
      JWT_SECRET: 'a-sufficiently-long-jwt-secret-value',
      JWT_REFRESH_SECRET: 'another-sufficiently-long-secret-value',
      STRIPE_SECRET_KEY: 'sk_live_51Abcdefghijklmnop',
      STRIPE_WEBHOOK_SECRET: 'whsec_abcdefghijklmnop',
      APP_URL: 'https://app.example.org',
      ALLOWED_ORIGINS: 'https://app.example.org',
      RESEND_API_KEY: 're_abcdefghijklmnop',
      CRITICAL_ALERT_TO: 'alerts@example.org',
      SENTRY_DSN: 'https://abc@o1.ingest.sentry.io/1',
      EMAIL_PHYSICAL_ADDRESS: '1 Example Street, Meridian, MS',
      FIELD_ENCRYPTION_KEY: 'c3VwZXJzZWNyZXQzMmJ5dGVrZXlmb3J0ZXN0aW5nIQ==',
    });
    expect(auditEnvAtBoot()).toEqual([]);
  });
});

describe('presence is not usability', () => {
  /**
   * The failure this closes: production had placeholder Stripe keys, and the
   * audit reported zero criticals -- the most reassuring-and-wrong thing it
   * could say about a payment path that could not work.
   */
  it('flags a placeholder Stripe secret key even though it IS set', () => {
    process.env.STRIPE_SECRET_KEY = 'placeholder';
    const f = auditEnv().find((x) => x.name === 'STRIPE_SECRET_KEY');
    expect(f).toBeDefined();
    expect(f!.severity).toBe('critical');
    expect(f!.unusable).toMatch(/placeholder/);
  });

  it('flags a Stripe key with the wrong shape', () => {
    process.env.STRIPE_SECRET_KEY = 'abcdef123456789';
    const f = auditEnv().find((x) => x.name === 'STRIPE_SECRET_KEY');
    expect(f!.unusable).toMatch(/does not look like a Stripe secret key/);
  });

  it('flags a webhook secret that is not a whsec_', () => {
    process.env.STRIPE_WEBHOOK_SECRET = 'sk_live_wrongthing';
    const f = auditEnv().find((x) => x.name === 'STRIPE_WEBHOOK_SECRET');
    expect(f!.unusable).toMatch(/whsec_/);
  });

  it('accepts real-shaped live and test keys', () => {
    process.env.STRIPE_SECRET_KEY = 'sk_live_51Abcdefghijklmnop';
    expect(auditEnv().some((x) => x.name === 'STRIPE_SECRET_KEY')).toBe(false);
    process.env.STRIPE_SECRET_KEY = 'sk_test_51Abcdefghijklmnop';
    expect(auditEnv().some((x) => x.name === 'STRIPE_SECRET_KEY')).toBe(false);
  });

  it('accepts a restricted key, which is legitimate here', () => {
    process.env.STRIPE_SECRET_KEY = 'rk_live_51Abcdefghijklmnop';
    expect(auditEnv().some((x) => x.name === 'STRIPE_SECRET_KEY')).toBe(false);
  });

  it('accepts a real whsec_ and a real Resend key', () => {
    process.env.STRIPE_WEBHOOK_SECRET = 'whsec_abcdefghijklmnop';
    process.env.RESEND_API_KEY = 're_abcdefghijklmnop';
    const names = auditEnv().map((f) => f.name);
    expect(names).not.toContain('STRIPE_WEBHOOK_SECRET');
    expect(names).not.toContain('RESEND_API_KEY');
  });

  it('treats a suspiciously short secret as unusable', () => {
    process.env.JWT_SECRET = 'abc';
    const f = auditEnv().find((x) => x.name === 'JWT_SECRET');
    expect(f!.unusable).toBeTruthy();
  });

  it('does not second-guess a variable it has no documented shape for', () => {
    // DATABASE_URL has no prefix rule here; a plausible value must pass.
    process.env.DATABASE_URL = 'postgresql://user:pass@host:5432/db';
    expect(auditEnv().some((x) => x.name === 'DATABASE_URL')).toBe(false);
  });

  it('reports unusable without a nearMiss, since the fix is to replace it', () => {
    process.env.STRIPE_WEBHOOK_SECRET = 'changeme';
    const f = auditEnv().find((x) => x.name === 'STRIPE_WEBHOOK_SECRET');
    expect(f!.nearMiss).toBeNull();
    expect(f!.unusable).toBeTruthy();
  });
});

describe('placeholder matching does not cry wolf', () => {
  /**
   * A false "unusable" on a working key is worse than silence: it trains the
   * operator to ignore this audit entirely. These pin the values that must
   * NOT be flagged.
   */
  it('accepts a real hostname that merely contains the word example', () => {
    process.env.APP_URL = 'https://app.example.org';
    expect(auditEnv().some((f) => f.name === 'APP_URL')).toBe(false);
  });

  it('accepts a Sentry DSN containing ingest hostnames', () => {
    process.env.SENTRY_DSN = 'https://abc123@o4507.ingest.us.sentry.io/4507';
    expect(auditEnv().some((f) => f.name === 'SENTRY_DSN')).toBe(false);
  });

  it('accepts a postal address, which is prose and not a secret', () => {
    process.env.EMAIL_PHYSICAL_ADDRESS = '1 Example Street, Meridian, MS 39301';
    expect(auditEnv().some((f) => f.name === 'EMAIL_PHYSICAL_ADDRESS')).toBe(false);
  });

  it('still catches the bare word example as a whole value', () => {
    process.env.CRITICAL_ALERT_TO = 'example';
    const f = auditEnv().find((x) => x.name === 'CRITICAL_ALERT_TO');
    expect(f!.unusable).toBeTruthy();
  });

  it('still catches an embedded placeholder marker', () => {
    process.env.STRIPE_SECRET_KEY = 'sk_live_CHANGEME_before_launch';
    const f = auditEnv().find((x) => x.name === 'STRIPE_SECRET_KEY');
    expect(f!.unusable).toMatch(/placeholder/);
  });
});
