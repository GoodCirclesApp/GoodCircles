import { describe, it, expect } from 'vitest';
import { scrub, sentryEnabled, captureServerError } from '../lib/sentry';

/**
 * What must never reach a third-party error tracker.
 *
 * Good Circles holds member addresses, encrypted tax identifiers, password
 * hashes and TOTP secrets. An error report is not a reason to copy any of that
 * somewhere new, and the failure mode is silent: a scrubber that quietly stops
 * matching ships member data to Sentry and nothing in the app looks wrong.
 */

describe('scrub', () => {
  it('redacts credentials whatever the casing or separator', () => {
    const out = scrub({
      password: 'hunter2',
      newPassword: 'hunter3',
      currentPassword: 'hunter1',
      TOTPCODE: '123456',
      totpSecret: 'v1:abc',
      'api-key': 'sk_live_xyz',
      refresh_token: 'rt_123',
      Authorization: 'Bearer abc',
      Cookie: 'gc_auth_token=abc',
    });
    for (const v of Object.values(out)) expect(v).toBe('[redacted]');
  });

  it('redacts the identifiers that carry legal weight', () => {
    const out = scrub({ taxId: '12-3456789', ein: '123456789', ssn: '000-00-0000',
                        routingNumber: '021000021', accountNumber: '123456789',
                        cardNumber: '4242424242424242', cvc: '123' });
    for (const v of Object.values(out)) expect(v).toBe('[redacted]');
  });

  it('redacts a recovery code, which is a second way into an admin account', () => {
    expect(scrub({ recoveryCode: 'ABCDE-FGHIJ' }).recoveryCode).toBe('[redacted]');
  });

  it('reaches into nested objects and arrays', () => {
    const out = scrub({ body: { user: { password: 'x', email: 'a@b.test' } },
                        list: [{ token: 't' }, { safe: 'keep' }] });
    expect(out.body.user.password).toBe('[redacted]');
    expect(out.list[0].token).toBe('[redacted]');
    expect(out.list[1].safe).toBe('keep');
  });

  it('keeps what is useful for debugging', () => {
    const out = scrub({ route: 'POST /api/auth/login', statusCode: 500,
                        requestId: 'req_1', userId: 'usr_1', role: 'MERCHANT' });
    expect(out).toEqual({ route: 'POST /api/auth/login', statusCode: 500,
                          requestId: 'req_1', userId: 'usr_1', role: 'MERCHANT' });
  });

  it('does not recurse forever on a cycle', () => {
    const a: any = { name: 'a' }; a.self = a;
    expect(() => scrub(a)).not.toThrow();
  });

  it('passes primitives and null through untouched', () => {
    expect(scrub(null)).toBeNull();
    expect(scrub(42)).toBe(42);
    expect(scrub('plain')).toBe('plain');
  });
});

describe('when SENTRY_DSN is not set', () => {
  it('reporting is off, so tests and development send nothing', () => {
    expect(sentryEnabled()).toBe(false);
  });

  it('capturing is a no-op rather than an error', () => {
    expect(() => captureServerError(new Error('probe'), { route: 'GET /x', statusCode: 500 }))
      .not.toThrow();
  });
});
