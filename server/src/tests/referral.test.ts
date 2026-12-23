import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { PrismaClient, Prisma } from '@prisma/client';
import { Decimal } from '@prisma/client/runtime/library';
import bcrypt from 'bcryptjs';
import { ReferralService } from '../services/referralService';
import { resetDb } from './helpers/resetDb';

const prisma = new PrismaClient();

/**
 * The referral system decides real money leaving the platform: a nonprofit
 * that recruits a merchant is owed $500 to $5,000 depending on how much
 * nonprofit funding that merchant goes on to generate. It had no tests at all.
 *
 * The invariant that matters most is that a tier pays ONCE. A duplicate payout
 * is money out of the door that nobody is owed, and it cannot be noticed by
 * looking at a dashboard, because both rows look legitimate.
 *
 * The second invariant is that the platform never pays out more than it earned
 * from the merchant being rewarded for. The split is 10% of net profit to the
 * nonprofit and 1% to the platform, so a merchant who has generated $7,500 of
 * nonprofit funding has earned the platform exactly $750 -- and tier one pays
 * $500 of that. The margin is real but thin, and the guard must hold.
 */
describe('ReferralService', () => {
  let nonprofitId: string;
  let merchantId: string;
  let neighborId: string;
  let listingId: string;

  beforeAll(async () => {
    await resetDb();
    await ReferralService.seedTiers();
  });

  beforeEach(async () => {
    await prisma.referralBonusPayout.deleteMany();
    await prisma.merchantReferral.deleteMany();
    await prisma.transaction.deleteMany();
    await prisma.productService.deleteMany();
    await prisma.merchant.deleteMany();
    await prisma.nonprofit.deleteMany();
    await prisma.user.deleteMany();

    const passwordHash = await bcrypt.hash('password1234', 12);

    const npUser = await prisma.user.create({
      data: { email: 'np@example.com', passwordHash, role: 'NONPROFIT' },
    });
    const np = await prisma.nonprofit.create({
      data: { userId: npUser.id, orgName: 'Meridian Literacy', ein: '00-0000001' },
    });
    nonprofitId = np.id;

    const mUser = await prisma.user.create({
      data: { email: 'm@example.com', passwordHash, role: 'MERCHANT' },
    });
    const m = await prisma.merchant.create({
      data: { userId: mUser.id, businessName: 'Corner Store', businessType: 'GOODS' },
    });
    merchantId = m.id;

    const nUser = await prisma.user.create({
      data: { email: 'n@example.com', passwordHash, role: 'NEIGHBOR' },
    });
    neighborId = nUser.id;

    const listing = await prisma.productService.create({
      data: { merchantId, name: 'Thing', price: 100, cogs: 40, type: 'GOODS', category: 'FOOD' },
    });
    listingId = listing.id;
  });

  /**
   * Books completed sales totalling the nonprofit funding asked for, with the
   * platform fee the real split would have produced: the nonprofit takes 10% of
   * net profit and the platform 1%, so the fee is always a tenth of the share.
   */
  const bookFunding = async (nonprofitFunding: number, opts: { feeRatio?: number; status?: string } = {}) => {
    const share = new Decimal(nonprofitFunding);
    const fee = share.mul(opts.feeRatio === undefined ? 0.1 : opts.feeRatio);
    return prisma.transaction.create({
      data: {
        neighborId,
        merchantId,
        productServiceId: listingId,
        nonprofitId,
        grossAmount: share.mul(10),
        nonprofitShare: share,
        platformFee: fee,
        paymentMethod: 'CARD',
        status: opts.status ?? 'COMPLETED',
      },
    });
  };

  const linkReferral = () => prisma.merchantReferral.create({
    data: { referringNonprofitId: nonprofitId, merchantId, referralCodeUsed: 'REF-TEST-00001' },
  });

  const payouts = () => prisma.referralBonusPayout.findMany({ include: { tier: true } });

  // ── referral codes ─────────────────────────────────────────────────────
  describe('referral codes', () => {
    it('generates a code on first request and returns the same one after', async () => {
      const first = await ReferralService.getReferralCode(nonprofitId);
      const second = await ReferralService.getReferralCode(nonprofitId);

      expect(first).toMatch(/^REF-/);
      expect(second).toBe(first);

      const np = await prisma.nonprofit.findUnique({ where: { id: nonprofitId } });
      expect(np?.referralCode).toBe(first);
    });

    it('refuses a nonprofit that does not exist rather than inventing a code', async () => {
      await expect(
        ReferralService.getReferralCode('00000000-0000-0000-0000-000000000000'),
      ).rejects.toThrow(/not found/i);
    });

    /**
     * A merchant types this code by hand off a flyer or an email, so its shape
     * is a functional requirement, not cosmetics. The old generator pasted the
     * whole org name in, punctuation included.
     */
    it('builds a code a merchant can type, whatever the org is called', async () => {
      const np = await prisma.nonprofit.create({
        data: {
          user: {
            create: {
              email: `punct-${Date.now()}@example.org`,
              passwordHash: 'x',
              role: 'NONPROFIT',
            },
          },
          orgName: 'Friends of C.H., Inc. & The Very Long Name Society',
          ein: '99-7654321',
        },
      });

      const code = await ReferralService.getReferralCode(np.id);

      expect(code).toMatch(/^REF-[A-Z0-9-]+-[A-Z0-9]{5}$/);
      expect(code.length).toBeLessThanOrEqual(24);
      expect(code).not.toMatch(/[.,&']/);
      expect(code).not.toMatch(/--/);
    });

    it('keeps ambiguous characters out of the random tail', async () => {
      const np = await prisma.nonprofit.create({
        data: {
          user: {
            create: {
              email: `tail-${Date.now()}@example.org`,
              passwordHash: 'x',
              role: 'NONPROFIT',
            },
          },
          orgName: 'Tail Test',
          ein: '99-7654322',
        },
      });

      const tail = (await ReferralService.getReferralCode(np.id)).split('-').pop()!;

      // O/0 and I/1 are the pairs people misread and mistype.
      expect(tail).toMatch(/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{5}$/);
    });

    it('gives two organizations with the same name different codes', async () => {
      const make = async (n: number) =>
        prisma.nonprofit.create({
          data: {
            user: {
              create: {
                email: `same-${n}-${Date.now()}@example.org`,
                passwordHash: 'x',
                role: 'NONPROFIT',
              },
            },
            orgName: 'Identical Name Foundation',
            ein: `99-765443${n}`,
          },
        });

      const [a, b] = [await make(1), await make(2)];
      const [codeA, codeB] = [
        await ReferralService.getReferralCode(a.id),
        await ReferralService.getReferralCode(b.id),
      ];

      expect(codeA).not.toBe(codeB);
    });

    it('still produces a usable code when the name has no letters or digits', async () => {
      const np = await prisma.nonprofit.create({
        data: {
          user: {
            create: {
              email: `sym-${Date.now()}@example.org`,
              passwordHash: 'x',
              role: 'NONPROFIT',
            },
          },
          orgName: '!!! ???',
          ein: '99-7654399',
        },
      });

      expect(await ReferralService.getReferralCode(np.id)).toMatch(/^REF-ORG-[A-Z0-9]{5}$/);
    });

    /**
     * Registration looks the typed code up with normalizeCode. If that stopped
     * matching what getReferralCode stores, every referral would be credited to
     * nobody -- the exact silent failure this pins shut.
     */
    it('matches a stored code when the merchant types it in lower case with stray spaces', async () => {
      const stored = await ReferralService.getReferralCode(nonprofitId);
      const asTyped = ReferralService.normalizeCode(`  ${stored.toLowerCase()}  `);

      expect(asTyped).toBe(stored);

      const found = await prisma.nonprofit.findUnique({ where: { referralCode: asTyped } });
      expect(found?.id).toBe(nonprofitId);
    });

    it('resolves no nonprofit for a code that was never issued', async () => {
      const found = await prisma.nonprofit.findUnique({
        where: { referralCode: ReferralService.normalizeCode('REF-NOPE-ZZZZZ') },
      });

      // Registration must refuse on this rather than drop the referral.
      expect(found).toBeNull();
    });
  });

  // ── the core: paying a tier ────────────────────────────────────────────
  describe('reaching a tier', () => {
    it('pays nothing when the merchant was never referred', async () => {
      await bookFunding(100000);
      await ReferralService.checkReferralBonuses(merchantId);
      expect(await payouts()).toHaveLength(0);
    });

    it('pays nothing below the first threshold', async () => {
      await linkReferral();
      await bookFunding(7499);
      await ReferralService.checkReferralBonuses(merchantId);
      expect(await payouts()).toHaveLength(0);
    });

    it('pays the Activation tier exactly at $7,500 of funding', async () => {
      await linkReferral();
      await bookFunding(7500);
      await ReferralService.checkReferralBonuses(merchantId);

      const paid = await payouts();
      expect(paid).toHaveLength(1);
      expect(paid[0].tier.tierName).toBe('Activation');
      expect(Number(paid[0].amount)).toBe(500);
      expect(Number(paid[0].nonprofitFundingAtPayout)).toBe(7500);
    });

    it('counts funding across several sales, not just the largest', async () => {
      await linkReferral();
      await bookFunding(3000);
      await bookFunding(3000);
      await bookFunding(1500);
      await ReferralService.checkReferralBonuses(merchantId);

      expect(await payouts()).toHaveLength(1);
    });

    it('ignores sales that are not completed', async () => {
      await linkReferral();
      await bookFunding(7500, { status: 'PENDING' });
      await ReferralService.checkReferralBonuses(merchantId);
      expect(await payouts()).toHaveLength(0);
    });

    it('pays every tier crossed at once when a single sale clears several', async () => {
      await linkReferral();
      await bookFunding(150000);
      await ReferralService.checkReferralBonuses(merchantId);

      const paid = await payouts();
      expect(paid).toHaveLength(4);
      const total = paid.reduce((s, p) => s + Number(p.amount), 0);
      expect(total).toBe(500 + 1000 + 2500 + 5000);
    });

    it('pays an inactive referral nothing', async () => {
      await linkReferral();
      await prisma.merchantReferral.update({ where: { merchantId }, data: { is_active: false } });
      await bookFunding(150000);
      await ReferralService.checkReferralBonuses(merchantId);
      expect(await payouts()).toHaveLength(0);
    });
  });

  // ── the invariant that protects the platform ───────────────────────────
  describe('the platform-fee invariant', () => {
    it('refuses a payout the merchant has not earned the platform', async () => {
      await linkReferral();
      // Threshold reached, but the platform took almost nothing on these sales.
      await bookFunding(7500, { feeRatio: 0.001 }); // $7.50 of fees against a $500 bonus
      await ReferralService.checkReferralBonuses(merchantId);

      expect(await payouts()).toHaveLength(0);
    });

    it('pays once the fees catch up', async () => {
      await linkReferral();
      await bookFunding(7500, { feeRatio: 0.001 });
      await ReferralService.checkReferralBonuses(merchantId);
      expect(await payouts()).toHaveLength(0);

      await bookFunding(1, { feeRatio: 600 }); // fees now comfortably cover it
      await ReferralService.checkReferralBonuses(merchantId);
      expect(await payouts()).toHaveLength(1);
    });

    it('never pays out more than the platform earned from that merchant', async () => {
      await linkReferral();
      await bookFunding(150000); // fees = $15,000
      await ReferralService.checkReferralBonuses(merchantId);

      const paid = await payouts();
      const totalPaid = paid.reduce((s, p) => s + Number(p.amount), 0);

      const txs = await prisma.transaction.findMany({ where: { merchantId, status: 'COMPLETED' } });
      const totalFees = txs.reduce((s, t) => s + Number(t.platformFee), 0);

      expect(totalPaid).toBeLessThanOrEqual(totalFees);
    });
  });

  // ── paying twice is the failure that costs real money ──────────────────
  describe('a tier pays once and only once', () => {
    it('does not pay the same tier again on a later sale', async () => {
      await linkReferral();
      await bookFunding(7500);
      await ReferralService.checkReferralBonuses(merchantId);
      expect(await payouts()).toHaveLength(1);

      await bookFunding(1000);
      await ReferralService.checkReferralBonuses(merchantId);

      const paid = await payouts();
      expect(paid).toHaveLength(1);
    });

    it('does not pay again when the same check is simply re-run', async () => {
      await linkReferral();
      await bookFunding(7500);

      await ReferralService.checkReferralBonuses(merchantId);
      await ReferralService.checkReferralBonuses(merchantId);
      await ReferralService.checkReferralBonuses(merchantId);

      expect(await payouts()).toHaveLength(1);
    });

    it('does not pay twice when two checks run concurrently', async () => {
      // This is the real-world shape: Stripe redelivers a webhook, or a webhook
      // and a settled-now sale land together. Both calls read the payout list
      // before either writes, so an application-level "have we paid this tier"
      // check cannot see the other in flight.
      await linkReferral();
      await bookFunding(7500);

      await Promise.all([
        ReferralService.checkReferralBonuses(merchantId),
        ReferralService.checkReferralBonuses(merchantId),
      ]);

      const paid = await payouts();
      const activation = paid.filter(p => p.tier.tierName === 'Activation');
      expect(activation).toHaveLength(1);
    });
  });

  // ── what the nonprofit is shown ────────────────────────────────────────
  describe('what the nonprofit sees', () => {
    it('reports the funding generated, the bonuses paid and the next tier', async () => {
      await linkReferral();
      await bookFunding(10000);
      await ReferralService.checkReferralBonuses(merchantId);

      const rows = await ReferralService.getNonprofitReferrals(nonprofitId);
      expect(rows).toHaveLength(1);

      const row: any = rows[0];
      expect(row.businessName).toBe('Corner Store');
      expect(Number(row.totalFundingGenerated)).toBe(10000);
      expect(Number(row.totalBonusesEarned)).toBe(500);
      expect(row.currentTier).toBe('Activation');
      expect(row.nextTier?.name).toBe('Established');
      expect(row.nextTier?.progress).toBeCloseTo(10000 / 25000, 4);
    });

    it('shows a referral that has generated nothing without inventing a tier', async () => {
      await linkReferral();

      const rows = await ReferralService.getNonprofitReferrals(nonprofitId);
      const row: any = rows[0];
      expect(Number(row.totalFundingGenerated)).toBe(0);
      expect(Number(row.totalBonusesEarned)).toBe(0);
      expect(row.currentTier).toBe('None');
      expect(row.nextTier?.name).toBe('Activation');
    });

    it('shows another nonprofit none of these referrals', async () => {
      await linkReferral();
      await bookFunding(10000);
      await ReferralService.checkReferralBonuses(merchantId);

      const passwordHash = await bcrypt.hash('password1234', 12);
      const otherUser = await prisma.user.create({
        data: { email: 'other@example.com', passwordHash, role: 'NONPROFIT' },
      });
      const other = await prisma.nonprofit.create({
        data: { userId: otherUser.id, orgName: 'Somebody Else', ein: '00-0000002' },
      });

      expect(await ReferralService.getNonprofitReferrals(other.id)).toHaveLength(0);
    });
  });

  // ── the published tiers must match what is paid ────────────────────────
  describe('the published tiers', () => {
    it('match the four tiers the dashboard advertises', async () => {
      const tiers = await prisma.referralBonusTier.findMany({
        orderBy: { nonprofitFundingThreshold: 'asc' },
      });

      expect(tiers.map(t => [t.tierName, Number(t.nonprofitFundingThreshold), Number(t.bonusAmount)]))
        .toEqual([
          ['Activation', 7500, 500],
          ['Established', 25000, 1000],
          ['High Volume', 75000, 2500],
          ['Anchor Merchant', 150000, 5000],
        ]);
    });

    it('does not duplicate tiers when seeded twice', async () => {
      await ReferralService.seedTiers();
      const tiers = await prisma.referralBonusTier.findMany();
      expect(tiers).toHaveLength(4);
    });
  });
});
