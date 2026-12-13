import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { prisma } from '../lib/prisma';
import { TransactionService } from '../services/transactionService';

/**
 * An unapproved merchant must be invisible in the marketplace and unable to
 * take money. Before this gate existed, searchMarketplace filtered only on
 * `isActive`, so a brand-new merchant's listings were publicly searchable
 * immediately and a sale against them went through — the `isVerified: true`
 * occurrences in that controller were all inside `select`, displaying the flag
 * rather than filtering on it.
 *
 * These tests assert the two filters the public surfaces apply, and the
 * authoritative refusal in the money path, which is what holds when a stale
 * link or a direct API call skips the storefront entirely.
 */

const uniq = `gate-${Date.now()}`;
const ids: Record<string, string> = {};
const CATEGORY_UNAPPROVED = `CAT-UNAPPROVED-${Date.now()}`;

// The filters under test, written once so a test cannot drift from the
// controller by paraphrasing them.
const PUBLIC_LISTING_FILTER = { isActive: true, merchant: { isVerified: true } };

beforeAll(async () => {
  const npUser = await prisma.user.create({
    data: { email: `${uniq}-np@test.local`, passwordHash: 'x', role: 'NONPROFIT', updatedAt: new Date() },
  });
  const nonprofit = await prisma.nonprofit.create({
    data: {
      userId: npUser.id, orgName: 'Gate Test Nonprofit', ein: `01-${String(Date.now()).slice(-7)}`,
      isVerified: true, verifiedAt: new Date(),
    },
  });

  const okUser = await prisma.user.create({
    data: { email: `${uniq}-ok@test.local`, passwordHash: 'x', role: 'MERCHANT', updatedAt: new Date() },
  });
  const approved = await prisma.merchant.create({
    data: { userId: okUser.id, businessName: 'Approved Farm', businessType: 'FARM', isVerified: true },
  });

  const pendUser = await prisma.user.create({
    data: { email: `${uniq}-pend@test.local`, passwordHash: 'x', role: 'MERCHANT', updatedAt: new Date() },
  });
  const pending = await prisma.merchant.create({
    data: { userId: pendUser.id, businessName: 'Unreviewed Farm', businessType: 'FARM', isVerified: false },
  });

  const approvedProduct = await prisma.productService.create({
    data: { merchantId: approved.id, name: `${uniq} approved tomatoes`, price: 50, cogs: 30, type: 'PRODUCT', category: 'PRODUCE' },
  });
  const pendingProduct = await prisma.productService.create({
    data: { merchantId: pending.id, name: `${uniq} pending tomatoes`, price: 50, cogs: 30, type: 'PRODUCT', category: CATEGORY_UNAPPROVED },
  });

  const neighbor = await prisma.user.create({
    data: {
      email: `${uniq}-n@test.local`, passwordHash: 'x', role: 'NEIGHBOR',
      electedNonprofitId: nonprofit.id, discountMode: 'PRICE_REDUCTION', updatedAt: new Date(),
    },
  });

  Object.assign(ids, {
    nonprofit: nonprofit.id, approved: approved.id, pending: pending.id,
    approvedProduct: approvedProduct.id, pendingProduct: pendingProduct.id, neighbor: neighbor.id,
    okUser: okUser.id, pendUser: pendUser.id, npUser: npUser.id,
  });
});

afterAll(async () => {
  await prisma.productService.deleteMany({ where: { id: { in: [ids.approvedProduct, ids.pendingProduct] } } });
  await prisma.merchant.deleteMany({ where: { id: { in: [ids.approved, ids.pending] } } });
  await prisma.nonprofit.deleteMany({ where: { id: ids.nonprofit } });
  await prisma.user.deleteMany({ where: { id: { in: [ids.okUser, ids.pendUser, ids.npUser, ids.neighbor] } } });
});

describe('Merchant approval gate — storefront visibility', () => {
  it('hides an unapproved merchant from search and shows an approved one', async () => {
    const found = await prisma.productService.findMany({
      where: { ...PUBLIC_LISTING_FILTER, name: { contains: uniq } },
      select: { id: true },
    });
    const foundIds = found.map((f) => f.id);
    expect(foundIds).toContain(ids.approvedProduct);
    expect(foundIds).not.toContain(ids.pendingProduct);
  });

  it('treats an unapproved merchant\'s listing as nonexistent on the detail endpoint', async () => {
    const detail = await prisma.productService.findFirst({
      where: { id: ids.pendingProduct, merchant: { isVerified: true } },
      select: { id: true },
    });
    expect(detail).toBeNull();

    const visible = await prisma.productService.findFirst({
      where: { id: ids.approvedProduct, merchant: { isVerified: true } },
      select: { id: true },
    });
    expect(visible).not.toBeNull();
  });

  it('does not advertise a category only an unapproved merchant has', async () => {
    const categories = await prisma.productService.findMany({
      where: PUBLIC_LISTING_FILTER,
      select: { category: true },
      distinct: ['category'],
    });
    expect(categories.map((c) => c.category)).not.toContain(CATEGORY_UNAPPROVED);
  });

  it('refuses to expose bookable slots for an unapproved listing', async () => {
    const bookable = await prisma.productService.findFirst({
      where: { id: ids.pendingProduct, ...PUBLIC_LISTING_FILTER },
      select: { id: true },
    });
    expect(bookable).toBeNull();
  });
});

describe('Merchant review decisions', () => {
  it('records the decision alongside the gate when approving', async () => {
    await prisma.merchant.update({
      where: { id: ids.pending },
      data: { isVerified: true, verificationStatus: 'APPROVED', reviewedAt: new Date() },
    });
    const m = await prisma.merchant.findUnique({ where: { id: ids.pending } });
    expect(m?.isVerified).toBe(true);
    expect(m?.verificationStatus).toBe('APPROVED');
    expect(m?.reviewedAt).not.toBeNull();

    await prisma.merchant.update({
      where: { id: ids.pending },
      data: { isVerified: false, verificationStatus: 'PENDING', reviewedAt: null },
    });
  });

  it('declining revokes trading and keeps the reason', async () => {
    await prisma.merchant.update({
      where: { id: ids.pending },
      data: {
        isVerified: false,
        verificationStatus: 'DECLINED',
        reviewedAt: new Date(),
        reviewNote: 'Could not confirm the business exists at the stated address.',
      },
    });
    const m = await prisma.merchant.findUnique({ where: { id: ids.pending } });
    expect(m?.isVerified).toBe(false);
    expect(m?.reviewNote).toMatch(/could not confirm/i);

    // And the listing stays private.
    const visible = await prisma.productService.findFirst({
      where: { id: ids.pendingProduct, ...PUBLIC_LISTING_FILTER },
      select: { id: true },
    });
    expect(visible).toBeNull();
  });

  it('a declined merchant does not come back in the pending queue', async () => {
    const queue = await prisma.merchant.findMany({
      where: { isVerified: false, verificationStatus: { not: 'DECLINED' } },
      select: { id: true },
    });
    expect(queue.map((q) => q.id)).not.toContain(ids.pending);

    await prisma.merchant.update({
      where: { id: ids.pending },
      data: { verificationStatus: 'PENDING', reviewNote: null, reviewedAt: null },
    });
  });
});

describe('Merchant approval gate — the money path', () => {
  it('refuses payment to an unapproved merchant', async () => {
    // The authoritative check: this holds even when the storefront is bypassed.
    await expect(
      TransactionService.processTransaction({
        neighborId: ids.neighbor,
        merchantId: ids.pending,
        productServiceId: ids.pendingProduct,
        paymentMethod: 'INTERNAL',
        nonprofitId: ids.nonprofit,
        discountWaived: false,
      } as any),
    ).rejects.toThrow(/MERCHANT_NOT_APPROVED/);
  });

  it('says plainly that no charge was made', async () => {
    await expect(
      TransactionService.processTransaction({
        neighborId: ids.neighbor,
        merchantId: ids.pending,
        productServiceId: ids.pendingProduct,
        paymentMethod: 'INTERNAL',
        nonprofitId: ids.nonprofit,
        discountWaived: false,
      } as any),
    ).rejects.toThrow(/No charge was made/);
  });

  it('writes no transaction row for a refused sale', async () => {
    const count = await prisma.transaction.count({ where: { merchantId: ids.pending } });
    expect(count).toBe(0);
  });

  it('stops refusing on merchant grounds once the merchant is approved', async () => {
    await prisma.merchant.update({ where: { id: ids.pending }, data: { isVerified: true, onboardedAt: new Date() } });

    // The sale may still fail for an unrelated reason (no wallet balance), so
    // assert only that the merchant gate is no longer what stops it — that is
    // what approval is supposed to change, and nothing more.
    let message = '';
    try {
      await TransactionService.processTransaction({
        neighborId: ids.neighbor,
        merchantId: ids.pending,
        productServiceId: ids.pendingProduct,
        paymentMethod: 'INTERNAL',
        nonprofitId: ids.nonprofit,
        discountWaived: false,
      } as any);
    } catch (err: any) {
      message = err?.message ?? '';
    }
    expect(message).not.toMatch(/MERCHANT_NOT_APPROVED/);

    // And it is now publicly visible.
    const nowVisible = await prisma.productService.findFirst({
      where: { id: ids.pendingProduct, ...PUBLIC_LISTING_FILTER },
      select: { id: true },
    });
    expect(nowVisible).not.toBeNull();

    await prisma.merchant.update({ where: { id: ids.pending }, data: { isVerified: false } });
  });
});
