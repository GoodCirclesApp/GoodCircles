import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Payout orchestration. The invariant worth more than all the others: a leg
 * that has already been sent is NEVER sent again. Paying a merchant twice is
 * not recoverable by apologising.
 */

const transfersCreate = vi.fn();
const findUnique = vi.fn();
const update = vi.fn();
const findMany = vi.fn();

vi.mock('../lib/prisma', () => ({
  prisma: {
    transaction: {
      findFirst: async () => null,
      findUnique: (...a: any[]) => findUnique(...a),
      update: (...a: any[]) => update(...a),
      findMany: (...a: any[]) => findMany(...a),
    },
  },
}));

vi.mock('../services/stripeService', () => ({
  getStripe: () => ({ transfers: { create: (...a: any[]) => transfersCreate(...a) } }),
}));

const { payoutTransaction, payoutPending } = await import('../services/transferService');

const txRow = (over: Record<string, any> = {}) => ({
  id: 'tx_1',
  status: 'COMPLETED',
  paymentMethod: 'STRIPE',
  merchantNet: 43.35,
  nonprofitShare: 1.5,
  platformFee: 0.15,
  neighborPays: 45,
  amountCharged: 46.66,
  appliedCredits: 0,
  stripeChargeId: 'ch_paid',
  merchantTransferId: null,
  nonprofitTransferId: null,
  // These cases are about HOW a merchant leg is sent -- amounts, idempotency
  // keys, partial failure -- not about when. The merchant share is now held in
  // the platform balance until the return window closes, so the fixture is a
  // sale whose window has already passed and whose transfer is therefore due.
  // Deferral itself is covered in deferredMerchantTransfer.test.ts.
  createdAt: new Date(Date.now() - 30 * 86400_000),
  merchantTransferDueAt: new Date(Date.now() - 23 * 86400_000),
  merchant: { id: 'm_1', stripeAccountId: 'acct_merchant' },
  nonprofit: { id: 'n_1', stripeAccountId: 'acct_nonprofit' },
  ...over,
});

beforeEach(() => {
  transfersCreate.mockReset();
  findUnique.mockReset();
  update.mockReset();
  findMany.mockReset();
  update.mockResolvedValue({});
});

describe('payoutTransaction — the happy path', () => {
  it('sends both legs with the right amounts in cents', async () => {
    findUnique.mockResolvedValue(txRow());
    transfersCreate
      .mockResolvedValueOnce({ id: 'tr_merchant' })
      .mockResolvedValueOnce({ id: 'tr_nonprofit' });

    const out = await payoutTransaction('tx_1');

    expect(out.status).toBe('COMPLETE');
    expect(transfersCreate).toHaveBeenCalledTimes(2);
    expect(transfersCreate.mock.calls[0][0]).toMatchObject({
      amount: 4335, currency: 'usd', destination: 'acct_merchant', transfer_group: 'tx_1',
    });
    expect(transfersCreate.mock.calls[1][0]).toMatchObject({
      amount: 150, destination: 'acct_nonprofit', transfer_group: 'tx_1',
    });
  });

  it('uses a stable per-leg idempotency key derived from the transaction', async () => {
    findUnique.mockResolvedValue(txRow());
    transfersCreate.mockResolvedValueOnce({ id: 'tr_m' }).mockResolvedValueOnce({ id: 'tr_n' });
    await payoutTransaction('tx_1');
    expect(transfersCreate.mock.calls[0][1]).toEqual({ idempotencyKey: 'gc_transfer_tx_1_merchant' });
    expect(transfersCreate.mock.calls[1][1]).toEqual({ idempotencyKey: 'gc_transfer_tx_1_nonprofit' });
  });

  it('records the merchant id before attempting the nonprofit leg', async () => {
    findUnique.mockResolvedValue(txRow());
    transfersCreate.mockResolvedValueOnce({ id: 'tr_m' }).mockResolvedValueOnce({ id: 'tr_n' });
    await payoutTransaction('tx_1');
    const wrote = update.mock.calls.map((c: any) => c[0].data);
    const iMerchant = wrote.findIndex((d: any) => d.merchantTransferId === 'tr_m');
    const iNonprofit = wrote.findIndex((d: any) => d.nonprofitTransferId === 'tr_n');
    expect(iMerchant).toBeGreaterThanOrEqual(0);
    expect(iMerchant).toBeLessThan(iNonprofit);
  });
});

describe('payoutTransaction — never pay twice', () => {
  it('does not re-send a leg that already has a transfer id', async () => {
    findUnique.mockResolvedValue(txRow({ merchantTransferId: 'tr_already' }));
    transfersCreate.mockResolvedValueOnce({ id: 'tr_nonprofit' });

    const out = await payoutTransaction('tx_1');

    expect(transfersCreate).toHaveBeenCalledTimes(1);
    expect(transfersCreate.mock.calls[0][0].destination).toBe('acct_nonprofit');
    expect(out.merchantTransferId).toBe('tr_already');
    expect(out.status).toBe('COMPLETE');
  });

  it('sends nothing at all when both legs are already out', async () => {
    findUnique.mockResolvedValue(
      txRow({ merchantTransferId: 'tr_m', nonprofitTransferId: 'tr_n' })
    );
    const out = await payoutTransaction('tx_1');
    expect(transfersCreate).not.toHaveBeenCalled();
    expect(out.status).toBe('COMPLETE');
  });
});

describe('payoutTransaction — partial failure', () => {
  it('raises a critical TRANSFER_FAILURE when only one leg lands', async () => {
    findUnique.mockResolvedValue(txRow());
    transfersCreate
      .mockResolvedValueOnce({ id: 'tr_merchant' })
      .mockRejectedValueOnce(new Error('insufficient funds'));

    const err: any = await payoutTransaction('tx_1').catch((e) => e);

    expect(err).toBeInstanceOf(Error);
    expect(err.critical).toBe('TRANSFER_FAILURE');
    expect(err.criticalDetail.status).toBe('PARTIAL');
    expect(err.criticalDetail.merchantTransferId).toBe('tr_merchant');
    expect(err.criticalDetail.nonprofitTransferId).toBeNull();
  });

  it('keeps the successful leg recorded so a retry does not repeat it', async () => {
    findUnique.mockResolvedValue(txRow());
    transfersCreate
      .mockResolvedValueOnce({ id: 'tr_merchant' })
      .mockRejectedValueOnce(new Error('boom'));
    await payoutTransaction('tx_1').catch(() => {});
    const wrote = update.mock.calls.map((c: any) => c[0].data);
    expect(wrote.some((d: any) => d.merchantTransferId === 'tr_merchant')).toBe(true);
  });

  it('reports FAILED, without throwing, when neither leg lands', async () => {
    findUnique.mockResolvedValue(txRow());
    transfersCreate.mockRejectedValue(new Error('stripe down'));
    const out = await payoutTransaction('tx_1');
    expect(out.status).toBe('FAILED');
    expect(out.merchantTransferId).toBeNull();
    expect(out.nonprofitTransferId).toBeNull();
    expect(out.errors).toHaveLength(2);
  });
});

describe('payoutTransaction — refuses to move money it should not', () => {
  it('skips a PENDING transaction', async () => {
    findUnique.mockResolvedValue(txRow({ status: 'PENDING' }));
    const out = await payoutTransaction('tx_1');
    expect(out.status).toBe('SKIPPED');
    expect(out.skippedReason).toMatch(/PENDING/);
    expect(transfersCreate).not.toHaveBeenCalled();
  });

  it('skips an ABANDONED transaction', async () => {
    findUnique.mockResolvedValue(txRow({ status: 'ABANDONED' }));
    const out = await payoutTransaction('tx_1');
    expect(out.status).toBe('SKIPPED');
    expect(transfersCreate).not.toHaveBeenCalled();
  });

  it('skips wallet settlement, which uses no Connect transfer', async () => {
    findUnique.mockResolvedValue(txRow({ paymentMethod: 'INTERNAL' }));
    const out = await payoutTransaction('tx_1');
    expect(out.status).toBe('SKIPPED');
    expect(transfersCreate).not.toHaveBeenCalled();
  });

  it('never pays out a sale no card paid for, such as an old cash or test order', async () => {
    findUnique.mockResolvedValue(txRow({ paymentMethod: 'CASH', stripeChargeId: null, stripePaymentIntentId: null }));
    const out = await payoutTransaction('tx_1');
    expect(out.status).toBe('SKIPPED');
    expect(out.skippedReason).toMatch(/no card payment/);
    expect(transfersCreate).not.toHaveBeenCalled();
  });

  it('skips when a payee has no Stripe account', async () => {
    findUnique.mockResolvedValue(txRow({ nonprofit: { id: 'n_1', stripeAccountId: null } }));
    const out = await payoutTransaction('tx_1');
    expect(out.status).toBe('SKIPPED');
    expect(transfersCreate).not.toHaveBeenCalled();
  });

  it('skips a transaction that does not exist', async () => {
    findUnique.mockResolvedValue(null);
    const out = await payoutTransaction('nope');
    expect(out.status).toBe('SKIPPED');
    expect(transfersCreate).not.toHaveBeenCalled();
  });
});

describe('payoutTransaction — amounts', () => {
  it('rounds half-cent amounts to whole cents', async () => {
    findUnique.mockResolvedValue(txRow({ merchantNet: 10.005, nonprofitShare: 0.014 }));
    transfersCreate.mockResolvedValueOnce({ id: 'a' }).mockResolvedValueOnce({ id: 'b' });
    await payoutTransaction('tx_1');
    expect(transfersCreate.mock.calls[0][0].amount).toBe(1001);
    expect(transfersCreate.mock.calls[1][0].amount).toBe(1);
  });

  it('does not create a zero-amount transfer', async () => {
    findUnique.mockResolvedValue(txRow({ nonprofitShare: 0 }));
    transfersCreate.mockResolvedValueOnce({ id: 'tr_m' });
    const out = await payoutTransaction('tx_1');
    expect(transfersCreate).toHaveBeenCalledTimes(1);
    expect(out.status).toBe('COMPLETE');
  });
});

describe('payoutPending', () => {
  it('attempts each candidate independently and survives one failing', async () => {
    findMany.mockResolvedValue([{ id: 'tx_a' }, { id: 'tx_b' }]);
    findUnique
      .mockResolvedValueOnce(txRow({ id: 'tx_a' }))
      .mockResolvedValueOnce(txRow({ id: 'tx_b' }));
    transfersCreate
      .mockResolvedValueOnce({ id: 'a_m' })
      .mockRejectedValueOnce(new Error('partial!'))
      .mockResolvedValueOnce({ id: 'b_m' })
      .mockResolvedValueOnce({ id: 'b_n' });

    const results = await payoutPending(10);

    expect(results).toHaveLength(2);
    expect(results[0].status).toBe('PARTIAL');
    expect(results[1].status).toBe('COMPLETE');
  });

  it('asks for the least recently tried first, then the oldest, so one stuck sale cannot block others', async () => {
    findMany.mockResolvedValue([]);
    await payoutPending(5);
    expect(findMany.mock.calls[0][0]).toMatchObject({
      orderBy: [{ transferAttemptedAt: { sort: 'asc', nulls: 'first' } }, { createdAt: 'asc' }],
      take: 5,
    });
  });
});

describe('the payout flag defaults to off', () => {
  it('ships disabled, because enabling it starts moving real money', async () => {
    const { FeatureFlagService } = await import('../services/featureFlagService');
    expect(FeatureFlagService.isEnabled('enable_connect_payouts')).toBe(false);
  });
});
