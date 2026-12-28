import { describe, it, expect, vi, beforeAll } from 'vitest';

/**
 * END-TO-END MONEY PATH, against a real Postgres with Stripe mocked.
 *
 * Every other test in this repo exercises one unit. This one runs the actual
 * sequence a sale goes through -- checkout, webhook settlement, payout -- with
 * real database writes, so the pieces are tested where they meet rather than
 * only in isolation. No real emails, no real Stripe account, nothing written
 * to production.
 */

const sessionsCreate = vi.fn();
const accountsRetrieve = vi.fn();
const transfersCreate = vi.fn();
const constructEvent = vi.fn();
const paymentIntentsRetrieve = vi.fn();

vi.mock('stripe', () => {
  class FakeStripe {
    checkout = { sessions: { create: sessionsCreate } };
    accounts = { retrieve: accountsRetrieve };
    transfers = { create: transfersCreate };
    webhooks = { constructEvent };
    paymentIntents = { retrieve: paymentIntentsRetrieve };
    constructor(_k?: string, _o?: any) {}
  }
  return { default: FakeStripe };
});

const readyAccount = (id: string) => ({
  id,
  details_submitted: true,
  payouts_enabled: true,
  capabilities: { transfers: 'active' },
  requirements: { currently_due: [] },
});

const mkRes = () => {
  const r: any = {
    statusCode: 200,
    body: null as any,
    status(c: number) { r.statusCode = c; return r; },
    json(b: any) { r.body = b; return r; },
    send(b: any) { r.body = b; return r; },
  };
  return r;
};

let prisma: any;
let TransactionService: any;
let handleWebhook: any;
let payoutTransaction: any;
let cardPriceFromCashPrice: any;
let cardPriceWithTax: any;
let cardCostUplift: any;

const uniq = `e2e-${Date.now()}`;
const ids: Record<string, string> = {};

beforeAll(async () => {
  process.env.STRIPE_SECRET_KEY = 'sk_test_e2efake';
  process.env.STRIPE_WEBHOOK_SECRET = 'whsec_e2efake';
  process.env.APP_URL = 'https://app.example.org';

  ({ prisma } = await import('../lib/prisma'));
  ({ TransactionService } = await import('../services/transactionService'));
  ({ handleWebhook } = await import('../controllers/paymentController'));
  ({ payoutTransaction } = await import('../services/transferService'));
  ({ cardPriceFromCashPrice, cardCostUplift, cardPriceWithTax } = await import('../lib/cardPricing'));

  // ── Seed the smallest world in which a sale is possible ──────────────────
  const npUser = await prisma.user.create({
    data: { email: `${uniq}-np@test.local`, passwordHash: 'x', role: 'NONPROFIT', updatedAt: new Date() },
  });
  const nonprofit = await prisma.nonprofit.create({
    data: {
      userId: npUser.id, orgName: 'E2E Test Nonprofit', ein: `00-${String(Date.now()).slice(-7)}`,
      isVerified: true, verifiedAt: new Date(), stripeAccountId: 'acct_np_e2e',
    },
  });

  const mUser = await prisma.user.create({
    data: { email: `${uniq}-m@test.local`, passwordHash: 'x', role: 'MERCHANT', updatedAt: new Date() },
  });
  const merchant = await prisma.merchant.create({
    data: {
      userId: mUser.id, businessName: 'E2E Test Farm', businessType: 'FARM', physicalCity: 'Meridian',
      isVerified: true, stripeAccountId: 'acct_m_e2e',
    },
  });

  const product = await prisma.productService.create({
    data: {
      merchantId: merchant.id, name: 'E2E Tomatoes', price: 50, cogs: 30,
      type: 'PRODUCT', category: 'PRODUCE',
    },
  });

  const neighbor = await prisma.user.create({
    data: {
      email: `${uniq}-n@test.local`, passwordHash: 'x', role: 'NEIGHBOR',
      electedNonprofitId: nonprofit.id, discountMode: 'PRICE_REDUCTION', updatedAt: new Date(),
    },
  });

  Object.assign(ids, {
    nonprofit: nonprofit.id, merchant: merchant.id,
    product: product.id, neighbor: neighbor.id,
  });
});

describe('a card sale, end to end', () => {
  it('creates a PENDING transaction and charges the CARD price, not the cash price', async () => {
    accountsRetrieve.mockImplementation(async (id: string) => readyAccount(id));
    sessionsCreate.mockResolvedValue({ id: 'cs_e2e_1', url: 'https://checkout.stripe.test/cs_e2e_1' });

    const result = await TransactionService.processTransaction({
      neighborId: ids.neighbor,
      merchantId: ids.merchant,
      productServiceId: ids.product,
      paymentMethod: 'CARD',
      nonprofitId: ids.nonprofit,
      discountWaived: false,
      discountMode: 'PRICE_REDUCTION',
      creditsToApply: 0,
    });

    ids.tx = result.transaction.id;

    // $50 MSRP, 10% off => $45 cash due. Split is on the cash price.
    const row = await prisma.transaction.findUnique({ where: { id: ids.tx } });
    expect(Number(row.grossAmount)).toBe(50);
    expect(Number(row.neighborPays)).toBe(45);

    // Not settled: nobody has paid yet.
    expect(row.status).toBe('PENDING');
    expect(row.completedAt).toBeNull();

    // Mississippi sales tax at the state rate. Meridian carries no local rate.
    //
    // The card uplift is part of taxable gross proceeds, so the charged total,
    // the uplift and the tax are solved together rather than computed in
    // sequence -- the uplift is grossed up over a total that includes the tax
    // ON the uplift. Derived from the solver here so this assertion cannot go
    // stale if a rate changes.
    const solved = cardPriceWithTax(45, 0.07);
    expect(Number(row.taxRate)).toBeCloseTo(0.07, 4);
    expect(row.taxClass).toBe('STANDARD');
    expect(Number(row.taxCollected)).toBeCloseTo(Number(solved.tax), 2);
    expect(Number(row.amountCharged)).toBeCloseTo(Number(solved.amountCharged), 2);
    expect(Number(row.cardCostUplift)).toBeCloseTo(Number(solved.uplift), 2);

    // Tax is charged on the cash price PLUS the uplift, so it exceeds the
    // cash-basis figure of $3.15 that a cash buyer would owe.
    expect(Number(row.taxCollected)).toBeGreaterThan(3.15);

    // The three parts sum to exactly what is charged, with no stray cent.
    expect(45 + Number(solved.uplift) + Number(solved.tax)).toBeCloseTo(Number(solved.amountCharged), 2);

    // The uplift and the tax are both pass-through and must NOT be in the
    // split. The split still sums to the cash price of the goods, exactly.
    const split = Number(row.merchantNet) + Number(row.nonprofitShare) + Number(row.platformFee);
    expect(split).toBeCloseTo(45, 2);

    // Stripe was asked for the CARD price in cents. createCheckoutSession maps
    // its `amount` param into line_items[0].price_data.unit_amount, so that is
    // what actually goes to Stripe and what must be asserted.
    expect(sessionsCreate).toHaveBeenCalledTimes(1);
    const sessionArg = sessionsCreate.mock.calls[0][0];
    expect(sessionArg.line_items[0].price_data.unit_amount).toBe(
      Math.round(Number(solved.amountCharged) * 100)
    );
    // The charge is grouped so both payout legs reconcile back to this sale.
    expect(sessionArg.payment_intent_data.transfer_group).toBe(ids.tx);

    // And the neighbor gets somewhere to pay.
    expect(result.stripeUrl).toBe('https://checkout.stripe.test/cs_e2e_1');
  });

  it('refuses to pay out while the sale is still PENDING', async () => {
    const out = await payoutTransaction(ids.tx);
    expect(out.status).toBe('SKIPPED');
    expect(out.skippedReason).toMatch(/PENDING/);
    expect(transfersCreate).not.toHaveBeenCalled();
  });

  it('settles on checkout.session.completed and records the real processor fee', async () => {
    constructEvent.mockReturnValue({
      id: `evt_${uniq}`,
      type: 'checkout.session.completed',
      data: { object: { id: 'cs_e2e_1', payment_intent: 'pi_e2e_1', metadata: { transactionId: ids.tx } } },
    });
    paymentIntentsRetrieve.mockResolvedValue({
      id: 'pi_e2e_1',
      latest_charge: { balance_transaction: { fee: 165 } }, // $1.65 in cents
    });

    const req: any = { headers: { 'stripe-signature': 'sig' }, body: Buffer.from('{}'), id: 'req-e2e' };
    const res = mkRes();
    await handleWebhook(req, res);

    const row = await prisma.transaction.findUnique({ where: { id: ids.tx } });
    expect(row.status).toBe('COMPLETED');
    expect(row.completedAt).not.toBeNull();
    expect(row.stripePaymentIntentId).toBe('pi_e2e_1');
    expect(Number(row.processorFeeActual)).toBeCloseTo(1.65, 2);

    // The collected uplift must cover the real fee.
    expect(Number(row.cardCostUplift)).toBeGreaterThanOrEqual(Number(row.processorFeeActual) - 0.01);
  });

  it('pays the nonprofit at once and holds the merchant share', async () => {
    transfersCreate.mockResolvedValueOnce({ id: 'tr_np_e2e' });

    const out = await payoutTransaction(ids.tx);
    // Not PARTIAL: the merchant share is waiting by design, not missing.
    expect(out.status).toBe('SCHEDULED');

    const row = await prisma.transaction.findUnique({ where: { id: ids.tx } });
    expect(row.nonprofitTransferId).toBe('tr_np_e2e');
    expect(row.merchantTransferId).toBeNull();
    expect(row.merchantTransferDueAt).not.toBeNull();

    // Exactly one transfer went out, and it was the nonprofit's.
    const calls = transfersCreate.mock.calls;
    expect(calls).toHaveLength(1);
    expect(calls[0][0].amount).toBe(Math.round(Number(row.nonprofitShare) * 100));
    expect(calls[0][0].destination).toBe('acct_np_e2e');
    expect(calls[0][0].transfer_group).toBe(ids.tx);
  });

  it('is idempotent while held: a replayed payout sends nothing further', async () => {
    const before = transfersCreate.mock.calls.length;
    const out = await payoutTransaction(ids.tx);
    expect(out.status).toBe('SCHEDULED');
    expect(transfersCreate.mock.calls.length).toBe(before);
  });

  it('pays the merchant once the return window has closed', async () => {
    // Move the due date into the past, as the passage of time would.
    await prisma.transaction.update({
      where: { id: ids.tx },
      data: { merchantTransferDueAt: new Date(Date.now() - 86400_000) },
    });
    transfersCreate.mockResolvedValueOnce({ id: 'tr_m_e2e' });

    const out = await payoutTransaction(ids.tx);
    expect(out.status).toBe('COMPLETE');

    const row = await prisma.transaction.findUnique({ where: { id: ids.tx } });
    expect(row.merchantTransferId).toBe('tr_m_e2e');
    expect(row.transferStatus).toBe('COMPLETE');

    const last = transfersCreate.mock.calls.at(-1)![0];
    expect(last.amount).toBe(Math.round(Number(row.merchantNet) * 100));
    expect(last.destination).toBe('acct_m_e2e');
    // Both legs share the transfer_group so they reconcile to one sale.
    expect(last.transfer_group).toBe(ids.tx);
  });

  it('is idempotent once paid: a replayed payout sends nothing further', async () => {
    const before = transfersCreate.mock.calls.length;
    const out = await payoutTransaction(ids.tx);
    expect(out.status).toBe('COMPLETE');
    expect(transfersCreate.mock.calls.length).toBe(before);
  });

  it('is idempotent: a replayed webhook does not double-settle', async () => {
    const req: any = { headers: { 'stripe-signature': 'sig' }, body: Buffer.from('{}'), id: 'req-e2e-2' };
    const res = mkRes();
    await handleWebhook(req, res);
    const rows = await prisma.transaction.findMany({ where: { id: ids.tx } });
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe('COMPLETED');
  });
});

describe('the gates actually refuse', () => {
  it('refuses a sale when the nonprofit is not verified', async () => {
    const u = await prisma.user.create({
      data: { email: `${uniq}-bad-np@test.local`, passwordHash: 'x', role: 'NONPROFIT', updatedAt: new Date() },
    });
    const bad = await prisma.nonprofit.create({
      data: { userId: u.id, orgName: 'Unverified Org', ein: `01-${String(Date.now()).slice(-7)}`, isVerified: false, stripeAccountId: 'acct_bad' },
    });

    await expect(
      TransactionService.processTransaction({
        neighborId: ids.neighbor, merchantId: ids.merchant, productServiceId: ids.product,
        paymentMethod: 'CARD', nonprofitId: bad.id, discountWaived: false,
        discountMode: 'PRICE_REDUCTION', creditsToApply: 0,
      })
    ).rejects.toThrow(/ELECTED_NONPROFIT_INELIGIBLE/);
  });

  it('refuses a sale when a payee cannot receive money yet', async () => {
    // getAccountReadiness caches a READY result for 60s, so the merchant
    // verified in the first test is still cached as payable. Clearing it is
    // what makes this assertion meaningful rather than a cache hit.
    const { __clearAccountReadinessCache } = await import('../services/stripeService');
    __clearAccountReadinessCache();
    accountsRetrieve.mockImplementation(async (id: string) =>
      id === 'acct_m_e2e'
        ? { ...readyAccount(id), details_submitted: false, payouts_enabled: false, capabilities: { transfers: 'inactive' } }
        : readyAccount(id)
    );

    await expect(
      TransactionService.processTransaction({
        neighborId: ids.neighbor, merchantId: ids.merchant, productServiceId: ids.product,
        paymentMethod: 'CARD', nonprofitId: ids.nonprofit, discountWaived: false,
        discountMode: 'PRICE_REDUCTION', creditsToApply: 0,
      })
    ).rejects.toThrow(/has not finished setting up payments/i);
  });

  it('refuses an unrecognised payment method rather than treating it as free', async () => {
    accountsRetrieve.mockImplementation(async (id: string) => readyAccount(id));
    await expect(
      TransactionService.processTransaction({
        neighborId: ids.neighbor, merchantId: ids.merchant, productServiceId: ids.product,
        paymentMethod: 'VENMO', nonprofitId: ids.nonprofit, discountWaived: false,
        discountMode: 'PRICE_REDUCTION', creditsToApply: 0,
      })
    ).rejects.toThrow(/Unrecognised payment method/i);
  });
});
