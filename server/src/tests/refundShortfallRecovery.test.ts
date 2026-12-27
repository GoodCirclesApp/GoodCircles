import { describe, it, expect, beforeEach, vi } from 'vitest';

/**
 * Refund shortfall recovery.
 *
 * The asymmetry that makes this worth testing: the platform earns $0.30 on a
 * $93.00 order and loses $86.70 when a transfer reversal fails. Stripe only
 * permits a reversal while the destination account still holds the funds, and
 * connected accounts pay out on a daily rolling basis by default, so a return
 * that arrives a week later finds an empty balance.
 *
 * Two defences are tested here:
 *   1. The balance is checked BEFORE the buyer's card is refunded, so an
 *      unrecoverable refund is refused rather than discovered afterwards.
 *   2. When a reversal does fail, the shortfall is recorded and then recovered
 *      by reducing the merchant's next transfer — the mechanism Stripe
 *      documents for exactly this.
 */

const refundsCreate = vi.fn();
const transfersCreateReversal = vi.fn();
const transfersCreate = vi.fn();
const balanceRetrieve = vi.fn();

vi.mock('../services/stripeService', async () => {
  const actual = await vi.importActual<any>('../services/stripeService');
  return {
    ...actual,
    getStripe: () => ({
      refunds: { create: refundsCreate },
      transfers: { create: transfersCreate, createReversal: transfersCreateReversal },
      balance: { retrieve: balanceRetrieve },
    }),
    connectedAccountAvailable: async (_acct: string) => {
      const b = await balanceRetrieve();
      const entry = b.available.find((x: any) => x.currency === 'usd');
      return (entry?.amount ?? 0) / 100;
    },
  };
});

const merchantUpdate = vi.fn();
const merchantFindUnique = vi.fn();

vi.mock('../lib/prisma', () => ({
  prisma: {
    transaction: { findUnique: vi.fn(), update: vi.fn() },
    merchant: { update: merchantUpdate, findUnique: merchantFindUnique },
    transactionRefund: { create: vi.fn() },
    $transaction: vi.fn(async (fn: any) =>
      fn({ transactionRefund: { create: vi.fn(async (a: any) => a.data) }, transaction: { update: vi.fn() } })
    ),
  },
}));

beforeEach(() => {
  vi.clearAllMocks();
  refundsCreate.mockResolvedValue({ id: 're_test' });
  transfersCreate.mockResolvedValue({ id: 'tr_new' });
});

// A $93.00 order: cash price $90.00, merchant $86.70, nonprofit $3.00, platform $0.30.
function sale(overrides: any = {}) {
  const { Decimal } = require('@prisma/client/runtime/library');
  return {
    id: 'tx_1',
    status: 'COMPLETED',
    paymentMethod: 'CARD',
    neighborId: 'n1',
    merchantId: 'm1',
    merchantNet: new Decimal('86.70'),
    nonprofitShare: new Decimal('3.00'),
    platformFee: new Decimal('0.30'),
    merchantTransferId: 'tr_old',
    stripePaymentIntentId: 'pi_1',
    merchant: { userId: 'mu1', stripeAccountId: 'acct_m', user: {} },
    nonprofit: { user: {} },
    refund: null,
    ...overrides,
  };
}

describe('the balance check happens before the card is touched', () => {
  it('refuses an unrecoverable refund, and refunds nothing', async () => {
    const { RefundService } = await import('../services/refundService');
    balanceRetrieve.mockResolvedValue({ available: [{ currency: 'usd', amount: 500 }] }); // $5.00

    await expect(
      RefundService.refundCardTransaction(sale(), 'n1', 'changed mind', 'NEIGHBOR', false)
    ).rejects.toThrow(/cannot be fully recovered/);

    // The decisive assertion: the buyer's card was never refunded, so there is
    // no unrecoverable loss to absorb.
    expect(refundsCreate).not.toHaveBeenCalled();
    expect(transfersCreateReversal).not.toHaveBeenCalled();
  });

  it('names the exact shortfall rather than a generic failure', async () => {
    const { RefundService } = await import('../services/refundService');
    balanceRetrieve.mockResolvedValue({ available: [{ currency: 'usd', amount: 500 }] });

    await expect(
      RefundService.refundCardTransaction(sale(), 'n1', undefined, 'NEIGHBOR', false)
    ).rejects.toThrow(/\$5\.00.*\$86\.70.*\$81\.70/s);
  });

  it('lets a platform admin proceed knowingly', async () => {
    const { RefundService } = await import('../services/refundService');
    balanceRetrieve.mockResolvedValue({ available: [{ currency: 'usd', amount: 500 }] });
    transfersCreateReversal.mockRejectedValue(new Error('Insufficient funds'));

    const result: any = await RefundService.refundCardTransaction(
      sale(), 'admin1', 'goodwill', 'PLATFORM', true
    );

    expect(refundsCreate).toHaveBeenCalled();
    expect(result.shortfallWarning).toMatch(/would absorb/);
  });

  it('does not block a refund it can recover', async () => {
    const { RefundService } = await import('../services/refundService');
    balanceRetrieve.mockResolvedValue({ available: [{ currency: 'usd', amount: 20000 }] }); // $200
    transfersCreateReversal.mockResolvedValue({ id: 'trr_1' });

    const result: any = await RefundService.refundCardTransaction(sale(), 'n1', undefined, 'NEIGHBOR');

    expect(refundsCreate).toHaveBeenCalled();
    expect(result.shortfallWarning).toBeNull();
    expect(result.merchantReversalFailed).toBe(false);
  });

  it('refunds the cash price less the donation, never the full card price', async () => {
    const { RefundService } = await import('../services/refundService');
    balanceRetrieve.mockResolvedValue({ available: [{ currency: 'usd', amount: 20000 }] });
    transfersCreateReversal.mockResolvedValue({ id: 'trr_1' });

    await RefundService.refundCardTransaction(sale(), 'n1', undefined, 'NEIGHBOR');

    // $86.70 + $0.30 = $87.00. The $3.00 donation and the card cost stay out.
    expect(refundsCreate.mock.calls[0][0].amount).toBe(8700);
    expect(refundsCreate.mock.calls[0][0].metadata.nonRefundableDonation).toBe('3');
  });
});

describe('a failed reversal becomes a recoverable debt', () => {
  it('records what the merchant owes instead of only logging it', async () => {
    const { RefundService } = await import('../services/refundService');
    balanceRetrieve.mockResolvedValue({ available: [{ currency: 'usd', amount: 20000 }] });
    transfersCreateReversal.mockRejectedValue(new Error('Insufficient funds in account'));

    await RefundService.refundCardTransaction(sale(), 'n1', undefined, 'NEIGHBOR');

    const call = merchantUpdate.mock.calls.find(c => c[0]?.data?.owedToPlatform?.increment);
    expect(call).toBeTruthy();
    expect(String(call![0].data.owedToPlatform.increment)).toBe('86.7');
    expect(call![0].where.id).toBe('m1');
  });

  it('still records the refund when recording the debt fails', async () => {
    const { RefundService } = await import('../services/refundService');
    balanceRetrieve.mockResolvedValue({ available: [{ currency: 'usd', amount: 20000 }] });
    transfersCreateReversal.mockRejectedValue(new Error('Insufficient funds'));
    merchantUpdate.mockRejectedValueOnce(new Error('db down'));

    // The buyer has been refunded. Throwing here would leave a refunded card
    // with no refund row, which would let the whole refund run a second time.
    const result: any = await RefundService.refundCardTransaction(sale(), 'n1', undefined, 'NEIGHBOR');
    expect(result.merchantReversalFailed).toBe(true);
  });
});
