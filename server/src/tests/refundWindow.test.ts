import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * The refund window.
 *
 * Both guides tell buyers and merchants that goods can be returned within 14
 * days. Until now the code enforced nothing at all: a refund could be demanded
 * any time, forever. The guides promised a limit that did not exist, and the
 * party it failed was the merchant, who was told a sale was settled when it
 * never was.
 *
 * The exemption matters as much as the rule. A platform admin can always
 * refund: chargebacks arrive for up to 120 days regardless, and a window that
 * blocked the platform from honouring one would be worse than no window.
 */

let txRow: any;
vi.mock('../lib/prisma', () => ({
  prisma: {
    transaction: { findUnique: async () => txRow, update: async () => ({}) },
    refund: { findFirst: async () => null },
    merchant: { update: async () => ({}) },
  },
}));
vi.mock('./stripeService', () => ({ getStripe: () => ({}) }));
vi.mock('../services/stripeService', () => ({
  getStripe: () => ({}),
  connectedAccountAvailable: async () => 1e9,
}));
vi.mock('../utils/logger', () => ({
  logger: { info: () => {}, warn: () => {}, error: () => {} },
}));

const { RefundService, REFUND_WINDOW_DAYS } = await import('../services/refundService');

const DAY = 86400_000;
const sale = (daysAgo: number) => ({
  id: 'tx_1',
  neighborId: 'buyer_1',
  paymentMethod: 'STRIPE',
  completedAt: new Date(Date.now() - daysAgo * DAY),
  createdAt: new Date(Date.now() - daysAgo * DAY),
  refund: null,
  merchant: { userId: 'merch_1', stripeAccountId: 'acct_m' },
  nonprofit: {},
});

const refundAs = (role: string, by: string) =>
  RefundService.refundTransaction('tx_1', by, role);

beforeEach(() => vi.clearAllMocks());

describe('inside the window', () => {
  it('a merchant may refund a sale from yesterday', async () => {
    txRow = sale(1);
    // It gets past the window check; what happens afterwards is Stripe's job
    // and is covered elsewhere. Only the window is under test here.
    await expect(refundAs('MERCHANT', 'merch_1')).rejects.not.toMatchObject({
      code: 'REFUND_WINDOW_CLOSED',
    });
  });

  it('allows a refund on the last day of the window', async () => {
    txRow = sale(REFUND_WINDOW_DAYS - 0.1);
    await expect(refundAs('MERCHANT', 'merch_1')).rejects.not.toMatchObject({
      code: 'REFUND_WINDOW_CLOSED',
    });
  });
});

describe('outside the window', () => {
  it('refuses the merchant, with a 409 and a reason they can act on', async () => {
    txRow = sale(REFUND_WINDOW_DAYS + 1);
    await expect(refundAs('MERCHANT', 'merch_1')).rejects.toMatchObject({
      code: 'REFUND_WINDOW_CLOSED',
      status: 409,
    });
  });

  it('still refuses the merchant long afterwards', async () => {
    txRow = sale(REFUND_WINDOW_DAYS + 30);
    await expect(refundAs('MERCHANT', 'merch_1')).rejects.toMatchObject({
      code: 'REFUND_WINDOW_CLOSED',
    });
  });

  it('names the window and the age in the message', async () => {
    txRow = sale(REFUND_WINDOW_DAYS + 6);
    await expect(refundAs('MERCHANT', 'merch_1')).rejects.toThrow(
      new RegExp(`${REFUND_WINDOW_DAYS}-day refund window`),
    );
  });
});

describe('the platform is never blocked by it', () => {
  it('an admin can still refund a year-old sale — chargebacks do not expire with the window', async () => {
    txRow = sale(365);
    await expect(refundAs('PLATFORM', 'admin_1')).rejects.not.toMatchObject({
      code: 'REFUND_WINDOW_CLOSED',
    });
  });
});
