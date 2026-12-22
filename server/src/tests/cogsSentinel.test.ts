import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';
import { CogsSentinelService, COGS_EDITS_PER_MONTH_LIMIT } from '../services/cogsSentinelService';
import { resetDb } from './helpers/resetDb';

const prisma = new PrismaClient();

/**
 * Cost of goods is the one number a merchant controls privately that decides
 * what a nonprofit receives: the split is ten percent of (discounted price -
 * cost), so raising a declared cost shrinks the donation while the shelf price
 * and every figure a shopper sees stay the same.
 *
 * These tests pin the two things that must hold: a change is always recorded,
 * and the cases a person should look at are actually raised.
 */
describe('CogsSentinelService', () => {
  let merchantId: string;

  beforeAll(async () => {
    await resetDb();
    const passwordHash = await bcrypt.hash('password123', 12);
    const user = await prisma.user.create({
      data: { email: 'cogs-merchant@example.com', passwordHash, role: 'MERCHANT' },
    });
    const merchant = await prisma.merchant.create({
      data: { userId: user.id, businessName: 'Cost Test Shop', businessType: 'GOODS' },
    });
    merchantId = merchant.id;
  });

  beforeEach(async () => {
    await prisma.priceSentinelFlag.deleteMany();
    await prisma.cogsChangeLog.deleteMany();
    await prisma.productService.deleteMany();
  });

  const makeListing = (name: string, price: number, cogs: number, category = 'FOOD', isClearance = false) =>
    prisma.productService.create({
      data: { merchantId, name, price, cogs, type: 'GOODS', category, isClearance },
    });

  const openFlags = (listingId: string) =>
    prisma.priceSentinelFlag.findMany({ where: { listingId, isResolved: false } });

  describe('recording changes', () => {
    it('writes every cost change, with the price at the time', async () => {
      const listing = await makeListing('Jam', 10, 4);

      await CogsSentinelService.recordChange(listing.id, merchantId, 4, 6, 10);

      const log = await prisma.cogsChangeLog.findMany({ where: { listingId: listing.id } });
      expect(log).toHaveLength(1);
      expect(Number(log[0].previousCogs)).toBe(4);
      expect(Number(log[0].newCogs)).toBe(6);
      expect(Number(log[0].priceAtChange)).toBe(10);
    });

    it('does not flag a cost changed within the monthly allowance', async () => {
      const listing = await makeListing('Jam', 10, 4);

      for (let i = 0; i < COGS_EDITS_PER_MONTH_LIMIT; i++) {
        await CogsSentinelService.recordChange(listing.id, merchantId, 4, 5, 10);
      }

      const flags = await openFlags(listing.id);
      expect(flags.filter(f => f.flagReason === 'COGS_EDITED_REPEATEDLY')).toHaveLength(0);
    });

    it('flags a cost changed more than twice in the month', async () => {
      const listing = await makeListing('Jam', 10, 4);

      for (let i = 0; i < COGS_EDITS_PER_MONTH_LIMIT + 1; i++) {
        await CogsSentinelService.recordChange(listing.id, merchantId, 4, 5, 10);
      }

      const flags = await openFlags(listing.id);
      const repeated = flags.filter(f => f.flagReason === 'COGS_EDITED_REPEATEDLY');
      expect(repeated).toHaveLength(1);
      expect(Number(repeated[0].suggestedMax)).toBe(COGS_EDITS_PER_MONTH_LIMIT + 1);
    });

    it('raises one flag, not a pile, when a merchant keeps editing', async () => {
      const listing = await makeListing('Jam', 10, 4);

      for (let i = 0; i < 6; i++) {
        await CogsSentinelService.recordChange(listing.id, merchantId, 4, 5, 10);
      }

      const flags = await openFlags(listing.id);
      expect(flags.filter(f => f.flagReason === 'COGS_EDITED_REPEATEDLY')).toHaveLength(1);
    });
  });

  describe('implausible costs', () => {
    it('flags a priced listing declaring no cost at all', async () => {
      const listing = await makeListing('Free lunch', 25, 0);

      await CogsSentinelService.checkListing(listing.id, 25, 0, 'FOOD', false);

      const flags = await openFlags(listing.id);
      expect(flags.map(f => f.flagReason)).toContain('COGS_ZERO_ON_PRICED_GOOD');
    });

    it('leaves a clearance listing alone, where zero cost is the rule', async () => {
      const listing = await makeListing('Last one', 25, 0, 'FOOD', true);

      await CogsSentinelService.checkListing(listing.id, 25, 0, 'FOOD', true);

      expect(await openFlags(listing.id)).toHaveLength(0);
    });
  });

  describe('comparison against category peers', () => {
    // Peers all sit at a 50% cost share.
    const seedPeers = async () => {
      await makeListing('Peer A', 100, 50);
      await makeListing('Peer B', 20, 10);
      await makeListing('Peer C', 60, 30);
    };

    it('says nothing when there are too few peers to compare against', async () => {
      const listing = await makeListing('Lonely', 100, 95);
      await makeListing('Only peer', 100, 50);

      await CogsSentinelService.checkListing(listing.id, 100, 95, 'FOOD', false);

      expect(await openFlags(listing.id)).toHaveLength(0);
    });

    it('flags a cost far above its category, which is what costs the nonprofit', async () => {
      await seedPeers();
      const listing = await makeListing('Suspiciously expensive to make', 100, 95);

      await CogsSentinelService.checkListing(listing.id, 100, 95, 'FOOD', false);

      const flags = await openFlags(listing.id);
      expect(flags.map(f => f.flagReason)).toContain('COGS_SHARE_ABOVE_CATEGORY');
    });

    it('flags a cost far below its category', async () => {
      await seedPeers();
      const listing = await makeListing('Suspiciously cheap to make', 100, 5);

      await CogsSentinelService.checkListing(listing.id, 100, 5, 'FOOD', false);

      const flags = await openFlags(listing.id);
      expect(flags.map(f => f.flagReason)).toContain('COGS_SHARE_BELOW_CATEGORY');
    });

    it('accepts a cost in line with its category', async () => {
      await seedPeers();
      const listing = await makeListing('Normal', 100, 48);

      await CogsSentinelService.checkListing(listing.id, 100, 48, 'FOOD', false);

      expect(await openFlags(listing.id)).toHaveLength(0);
    });

    it('clears its own flag once a corrected cost is back in range', async () => {
      await seedPeers();
      const listing = await makeListing('Corrected', 100, 95);

      await CogsSentinelService.checkListing(listing.id, 100, 95, 'FOOD', false);
      expect(await openFlags(listing.id)).not.toHaveLength(0);

      await prisma.productService.update({ where: { id: listing.id }, data: { cogs: 48 } });
      await CogsSentinelService.checkListing(listing.id, 100, 48, 'FOOD', false);

      expect(await openFlags(listing.id)).toHaveLength(0);
    });

    it('does not clear a repeated-edit flag just because the cost is now sensible', async () => {
      await seedPeers();
      const listing = await makeListing('Fiddled with', 100, 48);

      for (let i = 0; i < COGS_EDITS_PER_MONTH_LIMIT + 1; i++) {
        await CogsSentinelService.recordChange(listing.id, merchantId, 40, 48, 100);
      }
      await CogsSentinelService.checkListing(listing.id, 100, 48, 'FOOD', false);

      const flags = await openFlags(listing.id);
      expect(flags.map(f => f.flagReason)).toContain('COGS_EDITED_REPEATEDLY');
    });
  });

  describe('the review queue', () => {
    it('carries what the cost means for the cause, and the history behind it', async () => {
      const listing = await makeListing('Reviewed', 100, 0);
      await CogsSentinelService.recordChange(listing.id, merchantId, 40, 0, 100);
      await CogsSentinelService.checkListing(listing.id, 100, 0, 'FOOD', false);

      const queue = await CogsSentinelService.getOpenFlags();
      const entry = queue.find(f => f.listing.id === listing.id);

      expect(entry).toBeDefined();
      expect(entry!.listing.cogs).toBe(0);
      // A $100 listing at a 10% discount leaves $90 of net profit when cost is
      // zero, so the nonprofit's ten percent is $9.
      expect(entry!.listing.nonprofitShare).toBeCloseTo(9, 2);
      expect(entry!.merchant?.businessName).toBe('Cost Test Shop');
      expect(entry!.costHistory[0].from).toBe(40);
      expect(entry!.costHistory[0].to).toBe(0);
    });
  });
});
