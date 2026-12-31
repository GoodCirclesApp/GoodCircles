import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest';
import express from 'express';
import jwt from 'jsonwebtoken';
import type { AddressInfo } from 'node:net';

/**
 * Who may refund, through the real address the screens call. The merchant who
 * made the sale and Good Circles may. The buyer, another merchant, a nonprofit
 * and a view-only admin may not.
 */
const refunds = vi.fn(async (_a: any, _o?: any) => { await new Promise(r => setTimeout(r, 40)); return { id: 're_1' }; });
const reversals = vi.fn(async (..._a: any[]) => ({ id: 'trr_1' }));
let balance = 1_000_000;
vi.mock('stripe', () => ({ default: class {
  refunds = { create: refunds };
  transfers = { createReversal: reversals };
  balance = { retrieve: async () => ({ available: [{ currency: 'usd', amount: balance }] }) };
} }));
const mails: any[] = [];
vi.mock('../services/emailTransport', async (orig) => ({ ...(await orig() as any), transport: async (_f: string, m: any) => { mails.push(m); return { ok: true, id: 'm' }; } }));

const u = `authority-${Date.now()}`;
const who: Record<string, any> = {};
let prisma: any, server: any, base = '', merchantId = '', nonprofitId = '', productId = '';

const as = (k: string | null) => k ? { Authorization: `Bearer ${jwt.sign({ sub: who[k].id, role: who[k].role, mfa: true }, process.env.JWT_SECRET!, { expiresIn: '5m' })}` } : {};
const hit = async (k: string | null, path: string, body?: any) => {
  const r = await fetch(base + path, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', ...as(k) } as any, body: body && JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => null) as any };
};
const sale = (over = {}) => prisma.transaction.create({ data: {
  neighborId: who.buyer.id, merchantId, nonprofitId, productServiceId: productId, quantity: 2,
  grossAmount: 100, discountAmount: 10, nonprofitShare: 3, platformFee: 0.3, merchantNet: 86.7, neighborPays: 90, taxCollected: 6.52,
  amountCharged: 99.72, cardCostUplift: 3.2, paymentMethod: 'STRIPE', status: 'COMPLETED', completedAt: new Date(),
  stripePaymentIntentId: `pi_${u}_${Math.random()}`, stockHeld: 2, ...over } });
const refund = (k: string | null, id: string, x = {}) => hit(k, `/api/transactions/${id}/refund`, { reason: 'Item returned', ...x });
const statusOf = async (id: string) => (await prisma.transaction.findUnique({ where: { id } })).status;

beforeAll(async () => {
  process.env.STRIPE_SECRET_KEY = 'sk_test_x';
  ({ prisma } = await import('../lib/prisma'));
  const routes = (await import('../routes/refundRoutes')).default;
  const { listOrders } = await import('../controllers/marketplaceController');
  const { getTransactionHistory } = await import('../controllers/merchantController');
  const { getDashboard, getStats } = await import('../controllers/nonprofitController') as any;
  const { authenticateToken } = await import('../middleware/authMiddleware');
  for (const [k, role] of [['buyer', 'NEIGHBOR'], ['seller', 'MERCHANT'], ['rival', 'MERCHANT'], ['cause', 'NONPROFIT'], ['admin', 'PLATFORM'], ['viewer', 'PLATFORM_VIEWER']])
    who[k] = await prisma.user.create({ data: { email: `${u}-${k}@test.local`, firstName: k, passwordHash: 'x', role, updatedAt: new Date(), emailVerifiedAt: new Date() } });
  nonprofitId = (await prisma.nonprofit.create({ data: { userId: who.cause.id, orgName: 'Authority Cause', ein: `06-${String(Date.now()).slice(-7)}`, isVerified: true } })).id;
  merchantId = (await prisma.merchant.create({ data: { userId: who.seller.id, businessName: 'Authority Farm', businessType: 'FARM', isVerified: true, stripeAccountId: `acct_${u}` } })).id;
  await prisma.merchant.create({ data: { userId: who.rival.id, businessName: 'Rival Farm', businessType: 'FARM', isVerified: true } });
  productId = (await prisma.productService.create({ data: { merchantId, name: 'Quilt', price: 50, cogs: 30, type: 'PRODUCT', category: 'PRODUCE', trackStock: true, stockQuantity: 1 } })).id;
  const app = express(); app.use(express.json());
  app.use('/api/transactions', routes);
  app.get('/orders', authenticateToken, listOrders as any);
  app.get('/sales', authenticateToken, getTransactionHistory as any);
  if (getStats ?? getDashboard) app.get('/cause', authenticateToken, getStats ?? getDashboard);
  server = app.listen(0); base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server?.close());
beforeEach(() => { refunds.mockClear(); reversals.mockClear(); balance = 1_000_000; });

describe('who may refund', () => {
  it.each([['buyer', 403], ['rival', 403], ['cause', 403], ['viewer', 403], [null, 401]])('refuses %s', async (k, code) => {
    const t = await sale();
    expect((await refund(k as any, t.id)).status).toBe(code);
    expect(refunds).not.toHaveBeenCalled();
    expect(await statusOf(t.id)).toBe('COMPLETED');
  });

  it('tells the buyer who to ask', async () => {
    expect((await refund('buyer', (await sale()).id)).body.error).toMatch(/Contact the merchant, or email hello@goodcircles\.org/);
  });

  it.each([['buyer', 404], ['rival', 404], ['cause', 404], ['seller', 200], ['admin', 200], ['viewer', 200]])('shows the figures to %s: %i', async (k, code) => {
    expect((await hit(k as string, `/api/transactions/${(await sale()).id}/refund-preview`)).status).toBe(code);
  });
});

describe('the merchant', () => {
  it('sees figures that match the refund, and can put the item back in stock', async () => {
    const t = await sale();
    const p = (await hit('seller', `/api/transactions/${t.id}/refund-preview`)).body;
    expect(p).toMatchObject({ paid: 99.72, toBuyer: 93.52, nonprofitKeeps: 3, cardCostKept: 3.2, fromMerchant: 86.7, merchantAlreadyPaid: false, canRestock: true, allowed: true });
    expect(p.toBuyer + p.nonprofitKeeps + p.cardCostKept).toBeCloseTo(p.paid, 2);
    const before = (await prisma.productService.findUnique({ where: { id: productId } })).stockQuantity;
    const r = await refund('seller', t.id, { restock: true });
    expect(r).toMatchObject({ status: 201, body: { refunded: 93.52, restocked: 2 } });
    expect(r.body).not.toHaveProperty('merchantReversalFailed');
    expect(refunds.mock.calls[0][0].amount).toBe(9352);
    expect((await prisma.productService.findUnique({ where: { id: productId } })).stockQuantity).toBe(before + 2);
    const row = (await hit('seller', '/sales?refunds=1')).body.find((x: any) => x.id === t.id);
    expect(row.refund).toMatchObject({ amount: 93.52, reason: 'Item returned', byYou: true });
    expect((await hit('seller', '/sales')).body.some((x: any) => x.id === t.id)).toBe(false);
  });

  it('must give a reason, cannot force a loss on the platform, and is held to 14 days', async () => {
    const t = await sale();
    expect((await refund('seller', t.id, { reason: ' ' })).status).toBe(400);
    const old = await sale({ completedAt: new Date(Date.now() - 15 * 86400_000) });
    expect((await hit('seller', `/api/transactions/${old.id}/refund-preview`)).body).toMatchObject({ allowed: false });
    expect(await refund('seller', old.id)).toMatchObject({ status: 409, body: { code: 'REFUND_WINDOW_CLOSED' } });
    balance = 100;
    const paidOut = await sale({ merchantTransferId: 'tr_1' });
    expect((await refund('seller', paidOut.id, { acknowledgeShortfall: true })).status).toBe(409);
    expect(refunds).not.toHaveBeenCalled();
  });
});

describe('Good Circles', () => {
  it('can refund after 14 days, and the merchant is told', async () => {
    mails.length = 0;
    const t = await sale({ completedAt: new Date(Date.now() - 60 * 86400_000), merchantTransferId: 'tr_2' });
    expect((await refund('admin', t.id, { reason: 'Item damaged or not as described' })).status).toBe(201);
    expect(reversals.mock.calls[0][0]).toBe('tr_2');
    await vi.waitFor(() => expect(mails.some(m => /^We refunded a sale: Quilt/.test(m.subject) && JSON.stringify(m).includes('86.70') && JSON.stringify(m).includes('already been paid'))).toBe(true));
    expect((await hit('seller', '/sales?refunds=1')).body.find((x: any) => x.id === t.id).refund.byYou).toBe(false);
  });

  it('can knowingly cover a shortfall, and only when it says so', async () => {
    balance = 100;
    const t = await sale({ merchantTransferId: 'tr_3' });
    expect(await refund('admin', t.id)).toMatchObject({ status: 409, body: { shortfall: '85.7' } });
    expect((await refund('admin', t.id, { acknowledgeShortfall: true })).status).toBe(201);
  });

  it('records who did it and why', async () => {
    const t = await sale(); await refund('admin', t.id, { reason: 'Charged by mistake' });
    expect(await prisma.adminAuditLog.findFirst({ where: { targetId: t.id } })).toMatchObject({ adminId: who.admin.id, action: 'REFUND_TRANSACTION', detail: 'role=PLATFORM; reason=Charged by mistake' });
  });
});

it('pays once when the button is pressed twice or both sides refund together', async () => {
  const t = await sale();
  const r = await Promise.all([refund('seller', t.id), refund('admin', t.id), refund('seller', t.id)]);
  expect(r.map(x => x.status).sort()).toEqual([201, 409, 409]);
  expect(refunds).toHaveBeenCalledTimes(1);
  expect((await refund('admin', t.id)).body.error).toMatch(/already been refunded/);
});

it('tells the buyer until when they can ask', async () => {
  const t = await sale();
  const o = (await hit('buyer', '/orders')).body.orders.find((x: any) => x.id === t.id);
  expect(Math.round((new Date(o.refundableUntil).getTime() - Date.now()) / 86400_000)).toBe(14);
});
