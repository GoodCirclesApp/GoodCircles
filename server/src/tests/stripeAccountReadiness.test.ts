import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/**
 * The readiness gate is the only thing standing between "someone opened the
 * Stripe onboarding form" and "we took a customer's money for a payee who
 * cannot be paid". These tests pin the three behaviours that matter:
 * which account states are accepted, that failures are never cached, and
 * that an unreachable Stripe refuses the charge instead of waving it through.
 */

const retrieve = vi.fn();

vi.mock('stripe', () => {
  class FakeStripe {
    accounts = { retrieve };
    constructor(_key: string, _opts: any) {}
  }
  return { default: FakeStripe };
});

const account = (over: Record<string, any> = {}) => ({
  id: 'acct_test',
  details_submitted: true,
  payouts_enabled: true,
  capabilities: { transfers: 'active' },
  requirements: { currently_due: [] },
  ...over,
});

let svc: typeof import('../services/stripeService');

beforeEach(async () => {
  process.env.STRIPE_SECRET_KEY = 'sk_test_readiness';
  retrieve.mockReset();
  vi.resetModules();
  svc = await import('../services/stripeService');
  svc.__clearAccountReadinessCache();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('getAccountReadiness', () => {
  it('accepts a fully onboarded account', async () => {
    retrieve.mockResolvedValue(account());
    const r = await svc.getAccountReadiness('acct_1');
    expect(r.ready).toBe(true);
    expect(r.reason).toBeNull();
  });

  it('refuses an account that only STARTED onboarding (the bug this closes)', async () => {
    retrieve.mockResolvedValue(
      account({
        details_submitted: false,
        payouts_enabled: false,
        capabilities: { transfers: 'inactive' },
        requirements: { currently_due: ['individual.id_number', 'external_account'] },
      })
    );
    const r = await svc.getAccountReadiness('acct_2');
    expect(r.ready).toBe(false);
    expect(r.reason).toMatch(/onboarding has not been completed/);
    expect(r.currentlyDue).toEqual(['individual.id_number', 'external_account']);
  });

  it('refuses when the transfers capability is pending, even if details are in', async () => {
    retrieve.mockResolvedValue(account({ capabilities: { transfers: 'pending' } }));
    const r = await svc.getAccountReadiness('acct_3');
    expect(r.ready).toBe(false);
    expect(r.reason).toMatch(/transfers capability is "pending"/);
  });

  it('refuses when payouts are disabled', async () => {
    retrieve.mockResolvedValue(account({ payouts_enabled: false }));
    const r = await svc.getAccountReadiness('acct_4');
    expect(r.ready).toBe(false);
    expect(r.reason).toMatch(/payouts are not enabled/);
  });

  it('does NOT require charges_enabled — the payee never charges anyone', async () => {
    // Under separate charges and transfers the charge is on the platform
    // account. Requiring charges_enabled here would refuse payees who are
    // perfectly able to receive money.
    retrieve.mockResolvedValue(account({ charges_enabled: false }));
    const r = await svc.getAccountReadiness('acct_5');
    expect(r.ready).toBe(true);
  });

  it('treats a missing transfers capability as not ready', async () => {
    retrieve.mockResolvedValue(account({ capabilities: {} }));
    const r = await svc.getAccountReadiness('acct_6');
    expect(r.ready).toBe(false);
    expect(r.transfersCapability).toBeNull();
  });
});

describe('readiness caching', () => {
  it('caches a ready account to keep API calls off the checkout path', async () => {
    retrieve.mockResolvedValue(account());
    await svc.getAccountReadiness('acct_hot');
    await svc.getAccountReadiness('acct_hot');
    expect(retrieve).toHaveBeenCalledTimes(1);
  });

  it('never caches a NOT-ready result, so finishing onboarding takes effect at once', async () => {
    retrieve.mockResolvedValueOnce(account({ details_submitted: false }));
    const first = await svc.getAccountReadiness('acct_warm');
    expect(first.ready).toBe(false);

    // Merchant completes onboarding a moment later; no waiting out a TTL.
    retrieve.mockResolvedValueOnce(account());
    const second = await svc.getAccountReadiness('acct_warm');
    expect(second.ready).toBe(true);
    expect(retrieve).toHaveBeenCalledTimes(2);
  });

  it('re-checks a ready account once the cache window has passed', async () => {
    vi.useFakeTimers();
    retrieve.mockResolvedValue(account());
    await svc.getAccountReadiness('acct_cold');
    vi.advanceTimersByTime(61_000);
    await svc.getAccountReadiness('acct_cold');
    expect(retrieve).toHaveBeenCalledTimes(2);
  });

  it('keeps accounts separate in the cache', async () => {
    retrieve.mockResolvedValueOnce(account());
    retrieve.mockResolvedValueOnce(account({ payouts_enabled: false }));
    expect((await svc.getAccountReadiness('acct_a')).ready).toBe(true);
    expect((await svc.getAccountReadiness('acct_b')).ready).toBe(false);
  });
});

describe('assertAccountReady', () => {
  it('passes through a ready account', async () => {
    retrieve.mockResolvedValue(account());
    await expect(svc.assertAccountReady('acct_ok', 'merchant')).resolves.toMatchObject({ ready: true });
  });

  it('throws a 400 naming the role, without leaking currently_due into the message', async () => {
    retrieve.mockResolvedValue(
      account({ details_submitted: false, requirements: { currently_due: ['individual.ssn_last_4'] } })
    );
    const err = await svc.assertAccountReady('acct_bad', 'merchant').catch((e) => e);
    expect(err.statusCode).toBe(400);
    expect(err.stripeReadinessRole).toBe('merchant');
    // Verification requirements are attached for logs, never in the text a
    // shopper is shown.
    expect(err.stripeReadinessCurrentlyDue).toEqual(['individual.ssn_last_4']);
    expect(err.message).not.toMatch(/ssn/i);
  });

  it('gives the nonprofit case its own shopper-facing wording', async () => {
    retrieve.mockResolvedValue(account({ payouts_enabled: false }));
    const err = await svc.assertAccountReady('acct_np', 'nonprofit').catch((e) => e);
    expect(err.statusCode).toBe(400);
    expect(err.message).toMatch(/nonprofit/i);
  });

  it('FAILS CLOSED with a 503 when Stripe cannot be reached', async () => {
    // Taking money for a payee we could not verify is worse than a declined
    // checkout, so an API outage must refuse rather than proceed.
    retrieve.mockRejectedValue(new Error('ETIMEDOUT'));
    const err = await svc.assertAccountReady('acct_down', 'merchant').catch((e) => e);
    expect(err.statusCode).toBe(503);
    expect(err.message).toMatch(/could not verify/i);
  });
});
