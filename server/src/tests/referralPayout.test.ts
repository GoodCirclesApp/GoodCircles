import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { ReferralPayoutService } from '../services/referralPayoutService';
import { ReferralService } from '../services/referralService';
import { resetDb } from './helpers/resetDb';

/**
 * Settling a referral bonus.
 *
 * The thing under test is a RECORD of a payment made elsewhere -- Good Circles
 * sends the money from its own bank account and then says so here. So what
 * matters is that the record cannot be written twice, cannot be written against
 * a figure the admin did not see, and cannot quietly hide a shortfall.
 */
const prisma = new PrismaClient();

describe('ReferralPayoutService', () => {
  let nonprofitId: string;
  let merchantId: string;
  let referralId: string;
  let adminId: string;
  let neighborId: string;
  let listingId: string;
  let tierId: string;

  const seedSale = async (platformFee: string, nonprofitShare: string) =>
    prisma.transaction.create({
      data: {
        neighborId,
        merchantId,
        productServiceId: listingId,
        nonprofitId,
        grossAmount: '100',
        nonprofitShare,
        platformFee,
        paymentMethod: 'CARD',
        status: 'COMPLETED',
      },
    });

  beforeAll(async () => {
    await resetDb();
    await ReferralService.seedTiers();

    const tier = await prisma.referralBonusTier.findFirstOrThrow({
      orderBy: { nonprofitFundingThreshold: 'asc' },
    });
    tierId = tier.id;

    const npUser = await prisma.user.create({
      data: { email: `payout-np-${Date.now()}@example.org`, passwordHash: 'x', role: 'NONPROFIT' },
    });
    const np = await prisma.nonprofit.create({
      data: { userId: npUser.id, orgName: 'Payout Test Org', ein: `55-${Date.now() % 10000000}` },
    });
    nonprofitId = np.id;

    const mUser = await prisma.user.create({
      data: { email: `payout-m-${Date.now()}@example.org`, passwordHash: 'x', role: 'MERCHANT' },
    });
    const m = await prisma.merchant.create({
      data: { userId: mUser.id, businessName: 'Payout Test Merchant', businessType: 'GOODS' },
    });
    merchantId = m.id;

    const nUser = await prisma.user.create({
      data: { email: `payout-n-${Date.now()}@example.org`, passwordHash: 'x', role: 'NEIGHBOR' },
    });
    neighborId = nUser.id;

    const listing = await prisma.productService.create({
      data: { merchantId, name: 'Payout Test Listing', price: 100, cogs: 60, type: 'GOODS', category: 'FOOD' },
    });
    listingId = listing.id;

    const admin = await prisma.user.create({
      data: { email: `payout-admin-${Date.now()}@example.org`, passwordHash: 'x', role: 'PLATFORM' },
    });
    adminId = admin.id;
  });

  beforeEach(async () => {
    await prisma.referralBonusPayout.deleteMany();
    await prisma.merchantReferral.deleteMany();
    await prisma.transactionRefund.deleteMany().catch(() => {});
    await prisma.transaction.deleteMany();

    const referral = await prisma.merchantReferral.create({
      data: { referringNonprofitId: nonprofitId, merchantId, referralCodeUsed: 'REF-PAYOUT-TEST1' },
    });
    referralId = referral.id;
  });

  const owe = (amount: string) =>
    prisma.referralBonusPayout.create({
      data: { referralId, tierId, amount, nonprofitFundingAtPayout: '7500' },
    });

  // ── the obligation is not a payment ──────────────────────────────────
  it('records a new bonus as OWED with no paid date', async () => {
    const p = await owe('500');
    expect(p.status).toBe('OWED');
    expect(p.paidAt).toBeNull();
    expect(p.earnedAt).toBeInstanceOf(Date);
  });

  it('leaves it out of the owed list once it is paid', async () => {
    const p = await owe('500');
    await seedSale('750', '7500');

    expect((await ReferralPayoutService.listOwed()).map(o => o.id)).toContain(p.id);

    await ReferralPayoutService.markPaid({
      payoutId: p.id, adminUserId: adminId, method: 'ACH', reference: 'ACH-0001',
    });

    expect((await ReferralPayoutService.listOwed()).map(o => o.id)).not.toContain(p.id);
  });

  // ── coverage ─────────────────────────────────────────────────────────
  it('reports the bonus as covered when platform fees exceed it', async () => {
    const p = await owe('500');
    await seedSale('750', '7500');

    const c = await ReferralPayoutService.coverageFor(p.id);
    expect(c.platformFeesEarned.toString()).toBe('750');
    expect(c.cumulativeAfterPaying.toString()).toBe('500');
    expect(c.headroom.toString()).toBe('250');
    expect(c.covered).toBe(true);
  });

  it('counts only bonuses already paid, not other obligations still owed', async () => {
    await seedSale('750', '7500');
    const first = await owe('500');

    // A second tier owed but unpaid must not make the first look unaffordable.
    const second = await prisma.referralBonusTier.findFirstOrThrow({
      where: { id: { not: tierId } },
      orderBy: { nonprofitFundingThreshold: 'asc' },
    });
    await prisma.referralBonusPayout.create({
      data: { referralId, tierId: second.id, amount: '1000', nonprofitFundingAtPayout: '25000' },
    });

    expect((await ReferralPayoutService.coverageFor(first.id)).covered).toBe(true);
  });

  it('refuses a shortfall unless a reason is given, and changes nothing', async () => {
    const p = await owe('500');
    await seedSale('100', '1000'); // only $100 of platform fees earned

    const refused = await ReferralPayoutService.markPaid({
      payoutId: p.id, adminUserId: adminId, method: 'ACH', reference: 'ACH-0002',
    });

    expect(refused.ok).toBe(false);
    expect((refused as any).code).toBe('NOT_COVERED');
    expect((refused as any).coverage.shortfall).toBe('400');
    expect((await prisma.referralBonusPayout.findUniqueOrThrow({ where: { id: p.id } })).status).toBe('OWED');
  });

  it('allows the shortfall when a reason is given, and records the reason', async () => {
    const p = await owe('500');
    await seedSale('100', '1000');

    const res = await ReferralPayoutService.markPaid({
      payoutId: p.id, adminUserId: adminId, method: 'ACH', reference: 'ACH-0003',
      overrideReason: 'Goodwill payment agreed with the board on 23 December.',
    });

    expect(res.ok).toBe(true);
    const row = await prisma.referralBonusPayout.findUniqueOrThrow({ where: { id: p.id } });
    expect(row.status).toBe('PAID');
    expect(row.overrideReason).toMatch(/board/);
    // The coverage at the moment of payment is frozen on the row.
    expect(row.platformFeesAtPayout?.toString()).toBe('100');
  });

  it('leaves overrideReason null when the bonus was covered', async () => {
    const p = await owe('500');
    await seedSale('750', '7500');

    await ReferralPayoutService.markPaid({
      payoutId: p.id, adminUserId: adminId, method: 'CHECK', reference: 'CHK-1041',
      overrideReason: 'not needed, it is covered',
    });

    expect((await prisma.referralBonusPayout.findUniqueOrThrow({ where: { id: p.id } })).overrideReason).toBeNull();
  });

  // ── paying twice ─────────────────────────────────────────────────────
  it('refuses to record a second payment for the same bonus', async () => {
    const p = await owe('500');
    await seedSale('750', '7500');

    const first = await ReferralPayoutService.markPaid({
      payoutId: p.id, adminUserId: adminId, method: 'ACH', reference: 'ACH-0004',
    });
    const second = await ReferralPayoutService.markPaid({
      payoutId: p.id, adminUserId: adminId, method: 'ACH', reference: 'ACH-0005-DUPLICATE',
    });

    expect(first.ok).toBe(true);
    expect(second.ok).toBe(false);
    expect((second as any).code).toBe('ALREADY_SETTLED');

    // The first payment's reference stands; the duplicate did not overwrite it.
    const row = await prisma.referralBonusPayout.findUniqueOrThrow({ where: { id: p.id } });
    expect(row.paymentReference).toBe('ACH-0004');
  });

  it('records only one payment when two administrators click at the same moment', async () => {
    const p = await owe('500');
    await seedSale('750', '7500');

    const [a, b] = await Promise.all([
      ReferralPayoutService.markPaid({ payoutId: p.id, adminUserId: adminId, method: 'ACH', reference: 'RACE-A' }),
      ReferralPayoutService.markPaid({ payoutId: p.id, adminUserId: adminId, method: 'ACH', reference: 'RACE-B' }),
    ]);

    expect([a.ok, b.ok].filter(Boolean)).toHaveLength(1);
    expect((await prisma.referralBonusPayout.findUniqueOrThrow({ where: { id: p.id } })).status).toBe('PAID');
  });

  // ── paying a figure the admin did not approve ────────────────────────
  it('refuses when the amount changed since the admin opened the dialog', async () => {
    const p = await owe('500');
    await seedSale('750', '7500');
    await prisma.referralBonusPayout.update({ where: { id: p.id }, data: { amount: '2500' } });

    const res = await ReferralPayoutService.markPaid({
      payoutId: p.id, adminUserId: adminId, method: 'ACH', reference: 'ACH-0006', expectedAmount: '500',
    });

    expect(res.ok).toBe(false);
    expect((res as any).code).toBe('AMOUNT_CHANGED');
    expect((await prisma.referralBonusPayout.findUniqueOrThrow({ where: { id: p.id } })).status).toBe('OWED');
  });

  // ── what the screen is handed ────────────────────────────────────────
  it('names who to pay without exposing the EIN or any bank detail', async () => {
    await owe('500');
    await seedSale('750', '7500');

    const [row] = await ReferralPayoutService.listOwed();
    expect(row.nonprofit.orgName).toBe('Payout Test Org');
    expect(row.referredMerchant.businessName).toBe('Payout Test Merchant');

    const serialized = JSON.stringify(row);
    expect(serialized).not.toMatch(/ein/i);
    expect(serialized).not.toMatch(/routing|accountNumber/i);
  });

  it('attributes the payment to the administrator who recorded it', async () => {
    const p = await owe('500');
    await seedSale('750', '7500');

    await ReferralPayoutService.markPaid({
      payoutId: p.id, adminUserId: adminId, method: 'WIRE', reference: 'WIRE-77',
    });

    const row = await prisma.referralBonusPayout.findUniqueOrThrow({ where: { id: p.id } });
    expect(row.paidByUserId).toBe(adminId);
    expect(row.paymentMethod).toBe('WIRE');
    expect(row.paidAt).toBeInstanceOf(Date);
  });
});
