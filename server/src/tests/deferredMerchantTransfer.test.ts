import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * The merchant's share is held in the PLATFORM balance for the return window
 * and transferred afterwards.
 *
 * This replaces Stripe's payout hold, which is proven inert here: a fully
 * onboarded test merchant configured with delay_days = 7 received a transfer
 * whose balance transaction came back available_on the SAME DAY. delay_days
 * governs direct and on_behalf_of charges, and this platform uses separate
 * charges and transfers.
 *
 * The property that matters is not "the transfer is late". It is that a refund
 * inside the window has NOTHING TO REVERSE -- so there is no failed reversal,
 * no debt, and no dependence on the merchant's balance still holding the money.
 */

const transfersCreate = vi.fn(async (..._a: any[]) => ({ id: 'tr_new' }));
const txUpdate = vi.fn(async (..._a: any[]) => ({}));
let row: any;

vi.mock('../lib/prisma', () => ({
  prisma: {
    transaction: {
      findUnique: async () => row,
      update: (...a: any[]) => txUpdate(...a),
      findMany: async () => [],
    },
    merchant: { findUnique: async () => ({ owedToPlatform: 0 }), update: async () => ({}) },
  },
}));
vi.mock('../services/stripeService', () => ({
  getStripe: () => ({ transfers: { create: (...a: any[]) => transfersCreate(...a) } }),
}));
vi.mock('../utils/logger', () => ({
  logger: { info: () => {}, warn: () => {}, error: () => {} },
}));

const { payoutTransaction, MERCHANT_TRANSFER_HOLD_DAYS } = await import(
  '../services/transferService'
);

const DAY = 86400_000;
const base = (over: Record<string, any> = {}) => ({
  id: 'tx_1',
  status: 'COMPLETED',
  paymentMethod: 'STRIPE',
  stripeChargeId: 'ch_paid',
  merchantNet: 86.7,
  nonprofitShare: 3,
  platformFee: 0.3,
  amount: 93,
  taxCollected: 0,
  cardProcessingFee: 0,
  appliedCredits: 0,
  createdAt: new Date(),
  merchantTransferId: null,
  nonprofitTransferId: null,
  merchantTransferDueAt: null,
  merchantId: 'm1',
  merchant: { id: 'm1', stripeAccountId: 'acct_m' },
  nonprofit: { id: 'n1', stripeAccountId: 'acct_n' },
  ...over,
});

const legs = () =>
  transfersCreate.mock.calls.map((c: any[]) => c[0]?.metadata?.leg ?? c[0]?.destination);

beforeEach(() => {
  vi.clearAllMocks();
  row = base();
});

describe('at the moment of sale', () => {
  it('pays the nonprofit immediately', async () => {
    await payoutTransaction('tx_1');
    expect(legs()).toContain('nonprofit');
  });

  it('does NOT transfer the merchant share', async () => {
    await payoutTransaction('tx_1');
    expect(legs()).not.toContain('merchant');
  });

  it('schedules the merchant share for the close of the next payout cycle', async () => {
    // Payouts are now batched weekly rather than held a flat number of days per
    // sale, so the wait runs from 7 days to 14 depending where in the week the
    // sale fell. What must hold in every case is that it is never sooner than a
    // week -- that floor is what keeps a refund nettable against a later payout.
    const out = await payoutTransaction('tx_1');
    const days = (out.merchantTransferDueAt!.getTime() - row.createdAt.getTime()) / DAY;
    expect(days).toBeGreaterThanOrEqual(MERCHANT_TRANSFER_HOLD_DAYS);
    expect(days).toBeLessThanOrEqual(14);
    expect(out.merchantTransferDueAt!.getDay()).toBe(1); // paid on a Monday
  });

  it('reports SCHEDULED, not PARTIAL, so it raises no critical alert', async () => {
    const out = await payoutTransaction('tx_1');
    expect(out.status).toBe('SCHEDULED');
  });

  it('never throws for an ordinary held sale', async () => {
    await expect(payoutTransaction('tx_1')).resolves.toBeDefined();
  });
});

describe('once the window has closed', () => {
  beforeEach(() => {
    row = base({
      createdAt: new Date(Date.now() - (MERCHANT_TRANSFER_HOLD_DAYS + 1) * DAY),
      merchantTransferDueAt: new Date(Date.now() - DAY),
      nonprofitTransferId: 'tr_np_done',
    });
  });

  it('transfers the merchant share', async () => {
    await payoutTransaction('tx_1');
    expect(legs()).toContain('merchant');
  });

  it('completes, and does not pay the nonprofit twice', async () => {
    const out = await payoutTransaction('tx_1');
    expect(out.status).toBe('COMPLETE');
    expect(legs()).not.toContain('nonprofit');
  });
});

describe('the due date is set once and never pushed outwards', () => {
  it('a retry keeps the original due date rather than restarting the clock', async () => {
    const due = new Date(Date.now() + 2 * DAY);
    row = base({ merchantTransferDueAt: due, nonprofitTransferId: 'tr_np_done' });
    const out = await payoutTransaction('tx_1');
    expect(out.merchantTransferDueAt!.getTime()).toBe(due.getTime());
    expect(legs()).not.toContain('merchant');
    // Nothing may rewrite the due date on a retry.
    const wroteDue = txUpdate.mock.calls.some(
      (c: any[]) => c[0]?.data?.merchantTransferDueAt !== undefined,
    );
    expect(wroteDue).toBe(false);
  });
});
