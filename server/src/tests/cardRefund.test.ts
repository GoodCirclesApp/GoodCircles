import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';

/**
 * Card refunds. Until now refundService returned 501 for any non-wallet payment,
 * so a card buyer could not be refunded from inside the product at all.
 *
 * What these tests pin down is the ORDER and the FAILURE behaviour, because that
 * is where a refund does damage:
 *   - the buyer is refunded before the merchant's transfer is reversed;
 *   - if the reversal fails the refund still stands, because throwing would
 *     leave a refunded card with no refund row and allow a second refund;
 *   - if the Stripe refund itself fails, NOTHING is recorded, so it can retry;
 *   - both calls carry idempotency keys derived from the transaction id;
 *   - the nonprofit donation is never reversed.
 */

const refundsCreate = vi.fn();
const transfersCreateReversal = vi.fn();
const transfersCreate = vi.fn();
const sessionsCreate = vi.fn();
const accountsRetrieve = vi.fn();

vi.mock('stripe', () => {
  class FakeStripe {
    refunds = { create: refundsCreate };
    transfers = { create: transfersCreate, createReversal: transfersCreateReversal };
    checkout = { sessions: { create: sessionsCreate } };
    accounts = { retrieve: accountsRetrieve };
    constructor(_k?: string, _o?: any) {}
  }
  return { default: FakeStripe };
});

let prisma: any;
let RefundService: any;

const uniq = `refund-${Date.now()}`;
const ids: Record<string, string> = {};

async function seedCardSale(overrides: Record<string, any> = {}) {
  const sale = await prisma.transaction.create({
    data: {
      neighborId: ids.neighbor,
      merchantId: ids.merchant,
      productServiceId: ids.product,
      nonprofitId: ids.nonprofit,
      grossAmount: 50,
      nonprofitShare: 1.5,
      platformFee: 0.15,
      merchantNet: 43.35,
      paymentMethod: 'CARD',
      status: 'COMPLETED',
      stripePaymentIntentId: `pi_${Math.random().toString(36).slice(2)}`,
      merchantTransferId: `tr_${Math.random().toString(36).slice(2)}`,
      nonprofitTransferId: `tr_np_${Math.random().toString(36).slice(2)}`,
      ...overrides,
    },
  });
  return sale;
}

beforeAll(async () => {
  process.env.STRIPE_SECRET_KEY = 'sk_test_refundfake';
  ({ prisma } = await import('../lib/prisma'));
  ({ RefundService } = await import('../services/refundService'));

  const npUser = await prisma.user.create({
    data: { email: `${uniq}-np@test.local`, passwordHash: 'x', role: 'NONPROFIT', updatedAt: new Date() },
  });
  const nonprofit = await prisma.nonprofit.create({
    data: { userId: npUser.id, orgName: 'Refund Test NP', ein: `02-${String(Date.now()).slice(-7)}`, isVerified: true },
  });
  const mUser = await prisma.user.create({
    data: { email: `${uniq}-m@test.local`, passwordHash: 'x', role: 'MERCHANT', updatedAt: new Date() },
  });
  const merchant = await prisma.merchant.create({
    data: { userId: mUser.id, businessName: 'Refund Test Farm', businessType: 'FARM', isVerified: true },
  });
  const product = await prisma.productService.create({
    data: { merchantId: merchant.id, name: `${uniq} item`, price: 50, cogs: 30, type: 'PRODUCT', category: 'PRODUCE' },
  });
  const neighbor = await prisma.user.create({
    data: { email: `${uniq}-n@test.local`, passwordHash: 'x', role: 'NEIGHBOR', updatedAt: new Date() },
  });

  Object.assign(ids, {
    nonprofit: nonprofit.id, merchant: merchant.id, merchantUser: mUser.id,
    product: product.id, neighbor: neighbor.id,
  });
});

beforeEach(() => {
  refundsCreate.mockReset();
  transfersCreateReversal.mockReset();
  refundsCreate.mockResolvedValue({ id: 're_ok' });
  transfersCreateReversal.mockResolvedValue({ id: 'trr_ok' });
});

describe('Card refund — the happy path', () => {
  it('refunds the buyer everything except the donation', async () => {
    const sale = await seedCardSale();
    const result = await RefundService.refundTransaction(sale.id, ids.merchantUser, 'MERCHANT', 'changed mind');

    // 43.35 merchantNet + 0.15 platformFee = 43.50; the 1.50 donation stays put.
    expect(refundsCreate).toHaveBeenCalledTimes(1);
    const [args] = refundsCreate.mock.calls[0];
    expect(args.amount).toBe(4350);
    expect(Number(result.neighborRefund)).toBeCloseTo(43.5, 2);
    expect(Number(result.nonprofitDebit)).toBe(0);
  });

  it('reverses the merchant transfer for the merchant net only', async () => {
    const sale = await seedCardSale();
    await RefundService.refundTransaction(sale.id, ids.merchantUser, 'MERCHANT');

    expect(transfersCreateReversal).toHaveBeenCalledTimes(1);
    const [transferId, body] = transfersCreateReversal.mock.calls[0];
    expect(transferId).toBe(sale.merchantTransferId);
    expect(body.amount).toBe(4335);
  });

  it('never reverses the nonprofit transfer', async () => {
    const sale = await seedCardSale();
    await RefundService.refundTransaction(sale.id, ids.merchantUser, 'MERCHANT');

    const reversedIds = transfersCreateReversal.mock.calls.map((c: any[]) => c[0]);
    expect(reversedIds).not.toContain(sale.nonprofitTransferId);
  });

  it('refunds the buyer before reversing the merchant', async () => {
    const order: string[] = [];
    refundsCreate.mockImplementation(async () => { order.push('buyer'); return { id: 're_ord' }; });
    transfersCreateReversal.mockImplementation(async () => { order.push('merchant'); return { id: 'trr_ord' }; });

    const sale = await seedCardSale();
    await RefundService.refundTransaction(sale.id, ids.merchantUser, 'MERCHANT');
    expect(order).toEqual(['buyer', 'merchant']);
  });

  it('carries idempotency keys tied to the transaction', async () => {
    const sale = await seedCardSale();
    await RefundService.refundTransaction(sale.id, ids.merchantUser, 'MERCHANT');

    expect(refundsCreate.mock.calls[0][1].idempotencyKey).toBe(`gc-refund-buyer-${sale.id}`);
    expect(transfersCreateReversal.mock.calls[0][2].idempotencyKey).toBe(`gc-refund-reversal-${sale.id}`);
  });

  it('marks the transaction REFUNDED and blocks a second refund', async () => {
    const sale = await seedCardSale();
    await RefundService.refundTransaction(sale.id, ids.merchantUser, 'MERCHANT');

    const after = await prisma.transaction.findUnique({ where: { id: sale.id } });
    expect(after.status).toBe('REFUNDED');

    await expect(
      RefundService.refundTransaction(sale.id, ids.merchantUser, 'MERCHANT'),
    ).rejects.toThrow(/already been refunded/i);
  });
});

describe('Card refund — when Stripe fails', () => {
  it('records nothing when the buyer refund fails, so it can be retried', async () => {
    refundsCreate.mockRejectedValue(new Error('card_declined_refund'));
    const sale = await seedCardSale();

    await expect(
      RefundService.refundTransaction(sale.id, ids.merchantUser, 'MERCHANT'),
    ).rejects.toThrow(/could not be completed at Stripe/i);

    const refundRow = await prisma.transactionRefund.findFirst({ where: { transactionId: sale.id } });
    expect(refundRow).toBeNull();
    const after = await prisma.transaction.findUnique({ where: { id: sale.id } });
    expect(after.status).toBe('COMPLETED');
    expect(transfersCreateReversal).not.toHaveBeenCalled();
  });

  it('keeps the refund when the merchant reversal fails, and says the platform is short', async () => {
    transfersCreateReversal.mockRejectedValue(new Error('insufficient_funds'));
    const sale = await seedCardSale();

    const result = await RefundService.refundTransaction(sale.id, ids.merchantUser, 'MERCHANT');

    // The buyer is whole, so the refund stands. Throwing here would leave a
    // refunded card with no refund row and allow a duplicate refund.
    expect(result.merchantReversalFailed).toBe(true);
    expect(result.merchantReversalError).toMatch(/insufficient_funds/);

    const after = await prisma.transaction.findUnique({ where: { id: sale.id } });
    expect(after.status).toBe('REFUNDED');
    expect(after.transferError).toMatch(/Refund reversal failed/);
  });
});

describe('Card refund — what cannot be refunded', () => {
  it('refuses a sale that was never completed', async () => {
    const sale = await seedCardSale({ status: 'PENDING' });
    await expect(
      RefundService.refundTransaction(sale.id, ids.merchantUser, 'MERCHANT'),
    ).rejects.toThrow(/never captured|completed sale/i);
    expect(refundsCreate).not.toHaveBeenCalled();
  });

  it('refuses a sale with no Stripe reference instead of guessing', async () => {
    const sale = await seedCardSale({ stripePaymentIntentId: null, stripeChargeId: null });
    await expect(
      RefundService.refundTransaction(sale.id, ids.merchantUser, 'MERCHANT'),
    ).rejects.toThrow(/no Stripe payment reference/i);
    expect(refundsCreate).not.toHaveBeenCalled();
  });

  it('refuses a wallet-settled sale rather than moving custodial balances', async () => {
    // Every refund goes through Stripe now. A sale settled from an internal
    // balance has no Stripe charge to reverse, and shuffling custodial balances
    // is the stored-value exposure the platform is arranged to avoid.
    const sale = await seedCardSale({ paymentMethod: 'INTERNAL', stripePaymentIntentId: null });
    await expect(
      RefundService.refundTransaction(sale.id, ids.merchantUser, 'MERCHANT'),
    ).rejects.toThrow(/every refund goes through Stripe|internal wallet balance/i);
    expect(refundsCreate).not.toHaveBeenCalled();

    const row = await prisma.transactionRefund.findFirst({ where: { transactionId: sale.id } });
    expect(row).toBeNull();
  });

  it('still refuses a stranger', async () => {
    const sale = await seedCardSale();
    await expect(
      RefundService.refundTransaction(sale.id, 'some-other-user', 'NEIGHBOR'),
    ).rejects.toThrow(/not authorized/i);
    expect(refundsCreate).not.toHaveBeenCalled();
  });
});
