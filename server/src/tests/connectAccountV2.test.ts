import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Guards the Accounts v2 migration.
 *
 * Stripe REFUSES v1 `accounts.create` for this platform -- verified against the
 * live API on both the current version and the 2025-01-27.acacia version this
 * service pins. The v1 call could never have succeeded, which is why live and
 * test mode both held zero connected accounts for months without anyone
 * noticing: there was no error anyone saw, because nobody had completed
 * onboarding to produce one.
 *
 * These tests fail if anyone reverts to v1, drops the per-request API version,
 * or -- the one that would quietly hurt somebody -- lets a nonprofit keep
 * Stripe's default of debit_negative_balances: true.
 */

const accountsV2Create = vi.fn(async () => ({ id: 'acct_v2_test' }));
const balanceSettingsUpdate = vi.fn(async () => ({}));
const v1AccountsCreate = vi.fn();
const v1AccountsUpdate = vi.fn();

vi.mock('stripe', () => ({
  default: class {
    v2 = { core: { accounts: { create: accountsV2Create } } };
    balanceSettings = { update: balanceSettingsUpdate };
    accounts = { create: v1AccountsCreate, update: v1AccountsUpdate };
  },
}));

process.env.STRIPE_SECRET_KEY ||= 'sk_test_fake_for_unit_tests';
const { createConnectAccount, applyPayoutProtections } = await import('../services/stripeService');

beforeEach(() => vi.clearAllMocks());

describe('connected account creation', () => {
  it('uses Accounts v2, never the v1 endpoint Stripe refuses', async () => {
    await createConnectAccount('m@example.com', 'merchant');
    expect(accountsV2Create).toHaveBeenCalledTimes(1);
    expect(v1AccountsCreate).not.toHaveBeenCalled();
  });

  it('sends a per-request API version, because the pinned one rejects the v2 shape', async () => {
    await createConnectAccount('m@example.com', 'merchant');
    const [, opts] = accountsV2Create.mock.calls[0] as any[];
    expect(opts?.apiVersion).toMatch(/^\d{4}-\d{2}-\d{2}/);
  });

  it('makes the platform the fees and losses collector', async () => {
    await createConnectAccount('m@example.com', 'merchant');
    const [params] = accountsV2Create.mock.calls[0] as any[];
    expect(params.defaults.responsibilities).toEqual({
      fees_collector: 'application',
      losses_collector: 'application',
    });
  });

  it('records the account type in metadata, for reconciliation', async () => {
    await createConnectAccount('n@example.com', 'nonprofit');
    const [params] = accountsV2Create.mock.calls[0] as any[];
    expect(params.metadata).toEqual({ type: 'nonprofit' });
  });

  it('applies payout protections on creation, never leaving Stripe defaults in place', async () => {
    await createConnectAccount('n@example.com', 'nonprofit');
    expect(balanceSettingsUpdate).toHaveBeenCalledTimes(1);
  });
});

describe('payout protections', () => {
  const settingsFor = async (type: 'merchant' | 'nonprofit') => {
    await applyPayoutProtections('acct_x', type);
    const [params, opts] = balanceSettingsUpdate.mock.calls[0] as any[];
    return { payments: params.payments, opts };
  };

  it('holds merchant funds for the configured number of days', async () => {
    const { payments } = await settingsFor('merchant');
    expect(payments.settlement_timing.delay_days_override).toBe(7);
  });

  it('lets Stripe recover from a merchant bank when a reversal goes negative', async () => {
    const { payments } = await settingsFor('merchant');
    expect(payments.debit_negative_balances).toBe(true);
  });

  it('NEVER authorises debiting a nonprofit bank account', async () => {
    const { payments } = await settingsFor('nonprofit');
    // Stripe's v2 default here is true. Inheriting it would let Stripe pull
    // from a small charity's account. It must be set, and set false.
    expect(payments.debit_negative_balances).toBe(false);
  });

  it('puts no hold on a nonprofit, resetting to Stripe\u2019s lowest value', async () => {
    const { payments } = await settingsFor('nonprofit');
    expect(payments.settlement_timing.delay_days_override).toBe('');
  });

  it('scopes the settings to the connected account, not the platform', async () => {
    const { opts } = await settingsFor('merchant');
    expect(opts.stripeAccount).toBe('acct_x');
    expect(opts.apiVersion).toMatch(/^\d{4}-\d{2}-\d{2}/);
  });

  it('does not touch the v1 account object, where these settings no longer live', async () => {
    await applyPayoutProtections('acct_x', 'merchant');
    expect(v1AccountsUpdate).not.toHaveBeenCalled();
  });
});

describe('the contact email', () => {
  /**
   * Found in production, not in a test. The access token is signed with
   * { sub, role } only, so req.user.email was undefined, and that undefined
   * travelled all the way to Stripe, which answered:
   *
   *   "configuration.recipient: If configuration.recipient is supplied, the
   *    Account must have a contact email."
   *
   * Every earlier test called createConnectAccount with a literal address, so
   * none of them could have caught it. These assert the guard itself.
   */
  it.each([undefined, null, '', '   ', 'not-an-address'])(
    'refuses to create an account with %p as the contact email',
    async (bad) => {
      await expect(createConnectAccount(bad as any, 'merchant')).rejects.toThrow(
        /requires a contact email/i,
      );
      expect(accountsV2Create).not.toHaveBeenCalled();
    },
  );

  it('passes a real address through as contact_email', async () => {
    await createConnectAccount('shop@goodcircles.org', 'merchant');
    const [params] = accountsV2Create.mock.calls[0] as any[];
    expect(params.contact_email).toBe('shop@goodcircles.org');
  });
});
