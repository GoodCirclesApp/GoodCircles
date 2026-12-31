import { describe, it, expect, vi, beforeAll } from 'vitest';
import { calculateOrderTotals } from '../../../utils/financeEngine';

/**
 * The basket and the card must agree.
 *
 * Quantity was shown in the basket and then dropped on the way to the server:
 * three of something displayed three prices and charged one. These run the real
 * checkout handler against a real database with Stripe mocked, and compare what
 * Stripe is asked to charge with what the basket told the shopper.
 */
const sessionsCreate = vi.fn();
vi.mock('stripe', () => ({
  default: class {
    checkout = { sessions: { create: sessionsCreate } };
    accounts = { retrieve: async (id: string) => ({ id, details_submitted: true, payouts_enabled: true, capabilities: { transfers: 'active' }, requirements: { currently_due: [] } }) };
  },
}));

const mkRes = () => {
  const r: any = { statusCode: 200, body: null, status(c: number) { r.statusCode = c; return r; }, json(b: any) { r.body = b; return r; } };
  return r;
};

let prisma: any, checkout: any, getCheckoutStatus: any;
const u = `basket-${Date.now()}`;
const id: Record<string, string> = {};

beforeAll(async () => {
  process.env.STRIPE_SECRET_KEY = 'sk_test_basket';
  process.env.APP_URL = 'https://app.example.org';
  ({ prisma } = await import('../lib/prisma'));
  ({ checkout, getCheckoutStatus } = await import('../controllers/marketplaceController'));
  const user = (k: string, role: string, extra = {}) =>
    prisma.user.create({ data: { email: `${u}-${k}@test.local`, passwordHash: 'x', role, updatedAt: new Date(), ...extra } });
  const np = await prisma.nonprofit.create({ data: { userId: (await user('np', 'NONPROFIT')).id, orgName: 'Basket Cause', ein: `01-${String(Date.now()).slice(-7)}`, isVerified: true, stripeAccountId: `acct_np_${u}` } });
  const m = await prisma.merchant.create({ data: { userId: (await user('m', 'MERCHANT')).id, businessName: 'Basket Farm', businessType: 'FARM', physicalCity: 'Meridian', isVerified: true, stripeAccountId: `acct_m_${u}` } });
  const p = await prisma.productService.create({ data: { merchantId: m.id, name: 'Honey', price: 12.35, cogs: 7.1, type: 'PRODUCT', category: 'PRODUCE' } });
  const p2 = await prisma.productService.create({ data: { merchantId: m.id, name: 'Jam', price: 8, cogs: 3, type: 'PRODUCT', category: 'PRODUCE' } });
  const n = await user('n', 'NEIGHBOR', { electedNonprofitId: np.id });
  const other = await user('o', 'NEIGHBOR');
  Object.assign(id, { m: m.id, p: p.id, p2: p2.id, n: n.id, other: other.id });
});

let seq = 0;
const buy = async (items: any[]) => {
  const cs = `cs_${u.replace(/-/g, '_')}_${++seq}`;
  sessionsCreate.mockReset().mockResolvedValue({ id: cs, url: `https://pay.test/${cs}` });
  const res = mkRes();
  await checkout({ user: { id: id.n, role: 'NEIGHBOR' }, body: { items, paymentMethod: 'CARD' } } as any, res);
  return { res, cs };
};
const line = (productServiceId: string, quantity?: unknown) => ({ merchantId: id.m, productServiceId, quantity });

describe('quantity', () => {
  for (const qty of [1, 2, 3, 7, 24]) {
    it(`charges for ${qty}, to the cent the basket showed`, async () => {
      const { res } = await buy([line(id.p, qty)]);
      expect(res.statusCode).toBe(201);
      const arg = sessionsCreate.mock.calls[0][0];
      const shown = calculateOrderTotals(
        [{ quantity: qty, product: { id: id.p, name: 'Honey', price: 12.35, cogs: 7.1, category: 'PRODUCE', taxClass: 'STANDARD' } }] as any,
        'CARD', { discountRate: 0.1, donationRate: 0.1, platformFeeRate: 0.01 } as any, false, 'PRICE_REDUCTION', 0,
      );
      expect(arg.line_items[0].price_data.unit_amount).toBe(Math.round(shown.totalPaid * 100));
      expect(arg.metadata.quantity).toBe(String(qty));
      const row = await prisma.transaction.findUnique({ where: { id: res.body.orders[0].id } });
      expect(Number(row.grossAmount)).toBeCloseTo(12.35 * qty, 6);
      // The cost scales too, so the split still adds up to the price paid.
      expect(Number(row.merchantNet) + Number(row.nonprofitShare) + Number(row.platformFee)).toBeCloseTo(Number(row.neighborPays), 2);
      expect(Number(row.nonprofitShare)).toBeCloseTo((12.35 * 0.9 - 7.1) * qty * 0.1, 1);
    });
  }

  for (const bad of [0, -1, 1.5, '3', 1000, Number.NaN]) {
    it(`refuses a quantity of ${String(bad)} and never reaches Stripe`, async () => {
      const { res } = await buy([line(id.p, bad)]);
      expect(res.statusCode).toBe(400);
      expect(res.body.error).toMatch(/whole number/);
      expect(sessionsCreate).not.toHaveBeenCalled();
    });
  }
});

describe('what the shopper is told', () => {
  it('explains that items are paid for one at a time', async () => {
    const { res } = await buy([line(id.p, 1), line(id.p2, 1)]);
    expect(res.statusCode).toBe(400);
    expect(res.body.error).toMatch(/one item/i);
    expect(res.body.error).not.toMatch(/balance/i);
  });

  it('never shows an internal error', async () => {
    sessionsCreate.mockReset().mockRejectedValue(new Error('Invalid API Key provided: sk_live_abc'));
    const res = mkRes();
    await checkout({ user: { id: id.n, role: 'NEIGHBOR' }, body: { items: [line(id.p, 1)], paymentMethod: 'CARD' } } as any, res);
    expect(res.statusCode).toBe(500);
    expect(res.body.error).toMatch(/not been charged/);
    expect(res.body.error).not.toMatch(/sk_live/);
  });
});

describe('after paying', () => {
  it('tells the buyer, and only the buyer, how their payment stands', async () => {
    const { cs } = await buy([line(id.p, 2)]);
    const mine = mkRes();
    await getCheckoutStatus({ user: { id: id.n }, query: { session_id: cs } } as any, mine);
    expect(mine.body).toMatchObject({ status: 'PENDING', productName: 'Honey', productServiceId: id.p });
    expect(JSON.stringify(mine.body)).not.toMatch(/cogs/i);
    const theirs = mkRes();
    await getCheckoutStatus({ user: { id: id.other }, query: { session_id: cs } } as any, theirs);
    expect(theirs.statusCode).toBe(404);
  });
});

describe('the basket total and the server total', () => {
  it('match to the cent across ordinary prices, quantities and both tax rates', async () => {
    const { calculateDistribution } = await import('../services/transactionService');
    const { cardPriceWithTax } = await import('../lib/cardPricing');
    const off: string[] = [];
    for (let cents = 101; cents < 20000; cents += 37) for (const qty of [1, 2, 3, 5, 12]) for (const taxClass of ['STANDARD', 'GROCERY'] as const) {
      const price = cents / 100;
      const d = calculateDistribution(Number((price * qty).toFixed(2)), 0, false, false, 'PRICE_REDUCTION', 0, taxClass, 'Meridian' as any);
      const server = Number(cardPriceWithTax(d.neighborPays, d.taxRate).amountCharged);
      const shown = calculateOrderTotals([{ quantity: qty, product: { id: 'x', name: 'x', price, cogs: 0, category: 'c', taxClass } }] as any,
        'CARD', { discountRate: 0.1, donationRate: 0.1, platformFeeRate: 0.01 } as any, false, 'PRICE_REDUCTION', 0).totalPaid;
      if (Math.round(shown * 100) !== Math.round(server * 100)) off.push(`${price}x${qty} ${taxClass}: shown ${shown}, charged ${server}`);
    }
    expect(off).toEqual([]);
  });
});
