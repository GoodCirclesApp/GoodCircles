import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { prisma } from '../lib/prisma';
import { getDirectedFunding } from '../controllers/neighborController';

/**
 * The Directed Funding Ledger.
 *
 * The Governance screen has always rendered this table; until 26 December it read
 * a browser-local array nothing ever wrote, so it was permanently empty — true
 * while there had been no sales, and silently false from the first waived
 * discount onwards.
 *
 * Two things are worth holding still here. It must show waived discounts and only
 * waived discounts, because a transparency ledger that over-reports is as bad as
 * one that under-reports. And it must not publish members' full names to each
 * other: the fictional version did, and nobody agreed to that.
 */

const uniq = `directed-${Date.now()}`;
const ids: Record<string, string> = {};

const mkRes = () => {
  const r: any = {
    statusCode: 200,
    payload: null,
    status(c: number) { this.statusCode = c; return this; },
    json(p: any) { this.payload = p; return this; },
  };
  return r;
};

const asMember = () => ({ user: { id: ids.neighbor, role: 'NEIGHBOR' }, body: {}, params: {} }) as any;

beforeAll(async () => {
  const npUser = await prisma.user.create({
    data: { email: `${uniq}-np@test.local`, passwordHash: 'x', role: 'NONPROFIT', updatedAt: new Date() },
  });
  const nonprofit = await prisma.nonprofit.create({
    data: { userId: npUser.id, orgName: 'Directed Test NP', ein: `04-${String(Date.now()).slice(-7)}`, isVerified: true },
  });
  const mUser = await prisma.user.create({
    data: { email: `${uniq}-m@test.local`, passwordHash: 'x', role: 'MERCHANT', updatedAt: new Date() },
  });
  const merchant = await prisma.merchant.create({
    data: { userId: mUser.id, businessName: 'Directed Test Farm', businessType: 'FARM', isVerified: true },
  });
  const product = await prisma.productService.create({
    data: { merchantId: merchant.id, name: `${uniq} item`, price: 50, cogs: 30, type: 'PRODUCT', category: 'PRODUCE' },
  });
  const neighbor = await prisma.user.create({
    data: {
      email: `${uniq}-n@test.local`, passwordHash: 'x', role: 'NEIGHBOR',
      firstName: 'Timothy', lastName: 'Franklin', updatedAt: new Date(),
    },
  });
  const noName = await prisma.user.create({
    data: { email: `${uniq}-anon@test.local`, passwordHash: 'x', role: 'NEIGHBOR', updatedAt: new Date() },
  });

  Object.assign(ids, {
    nonprofit: nonprofit.id, merchant: merchant.id,
    product: product.id, neighbor: neighbor.id, noName: noName.id,
  });

  const base = {
    merchantId: merchant.id, productServiceId: product.id, nonprofitId: nonprofit.id,
    grossAmount: 50, nonprofitShare: 1.5, platformFee: 0.15, merchantNet: 43.35,
    paymentMethod: 'CARD', status: 'COMPLETED',
  };

  // waived, named buyer
  await prisma.transaction.create({
    data: { ...base, neighborId: neighbor.id, discountWaived: true, discountAmount: 5 },
  });
  // waived, buyer with no name on file
  await prisma.transaction.create({
    data: { ...base, neighborId: noName.id, discountWaived: true, discountAmount: 2.5 },
  });
  // NOT waived — must never appear
  await prisma.transaction.create({
    data: { ...base, neighborId: neighbor.id, discountWaived: false, discountAmount: 9.99 },
  });
  // waived but never paid for — must never appear
  await prisma.transaction.create({
    data: { ...base, neighborId: neighbor.id, discountWaived: true, discountAmount: 7.77, status: 'PENDING' },
  });
});

afterAll(async () => {
  await prisma.transaction.deleteMany({ where: { merchantId: ids.merchant } });
  await prisma.productService.deleteMany({ where: { merchantId: ids.merchant } });
  await prisma.merchant.deleteMany({ where: { id: ids.merchant } });
  await prisma.nonprofit.deleteMany({ where: { id: ids.nonprofit } });
  await prisma.user.deleteMany({ where: { email: { startsWith: uniq } } });
});

describe('getDirectedFunding', () => {
  it('refuses an unauthenticated caller', async () => {
    const res = mkRes();
    await getDirectedFunding({ body: {}, params: {} } as any, res);
    expect(res.statusCode).toBe(401);
  });

  it('shows a first name and last initial, never a full name', async () => {
    const res = mkRes();
    await getDirectedFunding(asMember(), res);

    const mine = res.payload.find((r: any) => Number(r.amount) === 5);
    expect(mine).toBeDefined();
    expect(mine.userName).toBe('Timothy F.');
    // The surname must not travel, in any field.
    expect(JSON.stringify(res.payload)).not.toContain('Franklin');
  });

  it('falls back to a neutral label when there is no name on file', async () => {
    const res = mkRes();
    await getDirectedFunding(asMember(), res);
    const anon = res.payload.find((r: any) => Number(r.amount) === 2.5);
    expect(anon.userName).toBe('A neighbour');
  });

  it('does not expose the contributor id', async () => {
    const res = mkRes();
    await getDirectedFunding(asMember(), res);
    expect(JSON.stringify(res.payload)).not.toContain(ids.neighbor);
  });

  it('lists only waived discounts, and only completed sales', async () => {
    const res = mkRes();
    await getDirectedFunding(asMember(), res);
    const amounts = res.payload.map((r: any) => Number(r.amount));
    expect(amounts).toContain(5);
    expect(amounts).toContain(2.5);
    // A discount that was taken, not waived — nothing was directed anywhere.
    expect(amounts).not.toContain(9.99);
    // Waived on a sale that never completed; counting it would inflate the ledger.
    expect(amounts).not.toContain(7.77);
  });

  it('names where the money went', async () => {
    const res = mkRes();
    await getDirectedFunding(asMember(), res);
    const mine = res.payload.find((r: any) => Number(r.amount) === 5);
    expect(mine.targetProjectName).toBe('Directed Test NP');
  });

  it('returns amounts as numbers, not Decimal strings', async () => {
    const res = mkRes();
    await getDirectedFunding(asMember(), res);
    for (const row of res.payload) expect(typeof row.amount).toBe('number');
  });
});
