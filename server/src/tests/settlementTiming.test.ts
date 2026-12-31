import { describe, it, expect, vi, beforeAll } from 'vitest';

/**
 * Nothing counts until it is paid.
 *
 * Starting a payment used to raise a project's total, a merchant's reported
 * sales and the local dollar record straight away. Runs the real sale and the
 * real webhook against a real database with Stripe mocked.
 */
let n = 0;
const constructEvent = vi.fn();
vi.mock('stripe', () => ({
  default: class {
    checkout = { sessions: { create: async () => ({ id: `cs_settle_${process.pid}_${++n}`, url: 'https://pay.test' }), expire: async (id: string) => ({ id, status: 'expired' }) } };
    accounts = { retrieve: async (id: string) => ({ id, details_submitted: true, payouts_enabled: true, capabilities: { transfers: 'active' }, requirements: { currently_due: [] } }) };
    webhooks = { constructEvent };
    paymentIntents = { retrieve: async () => ({}) };
  },
}));

let prisma: any, TransactionService: any, handleWebhook: any, releaseCheckout: any, LDG: any;
const u = `settle-${Date.now()}`;
const id: Record<string, string> = {};
beforeAll(async () => {
  Object.assign(process.env, { STRIPE_SECRET_KEY: 'sk_test_settle', STRIPE_WEBHOOK_SECRET: 'whsec_x', APP_URL: 'https://app.example.org' });
  ({ prisma } = await import('../lib/prisma'));
  ({ TransactionService } = await import('../services/transactionService'));
  ({ handleWebhook } = await import('../controllers/paymentController'));
  ({ releaseCheckout } = await import('../services/inventoryService'));
  ({ LocalDollarGraphService: LDG } = await import('../services/localDollarGraphService'));
  const user = (k: string, role: string) => prisma.user.create({ data: { email: `${u}-${k}@test.local`, passwordHash: 'x', role, updatedAt: new Date() } });
  id.np = (await prisma.nonprofit.create({ data: { userId: (await user('np', 'NONPROFIT')).id, orgName: 'Settle Cause', ein: `03-${String(Date.now()).slice(-7)}`, isVerified: true, stripeAccountId: `acct_np_${u}` } })).id;
  for (const k of ['m', 'm2']) {
    const mu = await user(k, 'MERCHANT'); id[`${k}User`] = mu.id;
    id[k] = (await prisma.merchant.create({ data: { userId: mu.id, businessName: k, businessType: 'FARM', physicalCity: 'Meridian', isVerified: true, stripeAccountId: `acct_${k}_${u}`, censusTractId: '28075000100' } })).id;
  }
  id.p = (await prisma.productService.create({ data: { merchantId: id.m, name: 'Settle Quilt', price: 100, cogs: 60, type: 'PRODUCT', category: 'PRODUCE' } })).id;
  id.project = (await prisma.communityInitiative.create({ data: { nonprofitId: id.np, title: 'Garden', description: 'x', fundingGoal: 500, createdBy: id.mUser } })).id;
});

const start = async (buyer: string, quantity = 2) => (await TransactionService.processTransaction({
  neighborId: buyer, merchantId: id.m, productServiceId: id.p, paymentMethod: 'CARD', nonprofitId: id.np,
  discountWaived: true, waivedToInitiativeId: id.project, quantity,
})).transaction;
const paid = async (t: any, evt = `evt_${u}_${++n}`) => {
  constructEvent.mockReturnValue({ id: evt, type: 'checkout.session.completed', data: { object: { id: 'cs', metadata: { transactionId: t.id } } } });
  const res: any = { statusCode: 200, status(c: number) { this.statusCode = c; return this; }, json() { return this; }, send() { return this; } };
  await handleWebhook({ headers: {}, body: Buffer.from('{}') } as any, res);
  expect(res.statusCode).toBe(200);
};
const totals = async (t: any) => ({
  project: Number((await prisma.communityInitiative.findUnique({ where: { id: id.project } })).currentFunding),
  reported: Number((await prisma.taxReportingFlag.findFirst({ where: { merchantId: id.m } }))?.grossSales ?? 0),
  edges: await prisma.localDollarEdge.count({ where: { transactionId: t.id } }),
  owed: await prisma.merchantObligation.count({ where: { transactionId: t.id } }),
});

describe('a sale counts when it is paid, not when it is started', () => {
  it('starting, then walking away, changes nothing', async () => {
    const t = await start(id.m2User);
    await new Promise(r => setTimeout(r, 200));
    const nothing = { project: 0, reported: 0, edges: 0, owed: 0 };
    expect(await totals(t)).toEqual(nothing);
    await releaseCheckout(t.id);
    await LDG.reconcile(5000);
    expect(await totals(t)).toEqual(nothing);
  });

  it('paying counts it once, even if Stripe sends the notice twice', async () => {
    const t = await start(id.m2User);
    await paid(t);
    // owed 0: the card already paid for it, so one merchant owes the other nothing.
    const once = { project: 20, reported: 200, edges: 1, owed: 0 };
    expect(await totals(t)).toEqual(once);
    await paid(t);
    expect(await totals(t)).toEqual(once);
    const edge = await prisma.localDollarEdge.findFirst({ where: { transactionId: t.id } });
    expect(Number(edge.cogs)).toBe(120);
  });
});

describe('buying needs a confirmed email address', () => {
  it('is required on both ways to buy', async () => {
    const { requireConfirmedEmail } = await import('../middleware/emailConfirmedMiddleware');
    const guarded = (router: any, path: string) => router.stack
      .find((l: any) => l.route?.path === path && l.route.methods.post)
      .route.stack.some((l: any) => l.handle === requireConfirmedEmail);
    expect(guarded((await import('../routes/marketplaceRoutes')).default, '/checkout')).toBe(true);
    expect(guarded((await import('../routes/bookingRoutes')).default, '/')).toBe(true);
  });
});
