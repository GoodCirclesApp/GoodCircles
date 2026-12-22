import { prisma } from '../lib/prisma';
import { Decimal } from '@prisma/client/runtime/library';
import { GC_DISCOUNT_RATE } from '../lib/splitRates';
import { logger } from '../utils/logger';

/**
 * Watches what merchants declare as their cost of goods.
 *
 * Why this matters more than it looks: the 10/10/1 split is taken on NET
 * PROFIT, not on revenue. The nonprofit's share is ten percent of
 * (discounted price - cost). So a merchant who raises their declared cost
 * shrinks the nonprofit's cut while the shelf price, the member's discount and
 * every figure a shopper sees stay exactly the same. It is the one number in
 * the system a merchant controls privately that decides what a charity
 * receives, and until now nothing watched it and nothing recorded what it used
 * to be.
 *
 * WHAT THIS CAN AND CANNOT DO. There is no market-rate data source here. This
 * does NOT verify a cost against what things actually cost wholesale -- it
 * compares a listing against the other listings in its own category on this
 * platform, which is the same approach PriceSentinelService takes for prices,
 * plus a few checks for costs that cannot be right whatever the market says.
 * Naming it accurately matters: a flag means "a person should look at this",
 * never "this is proven wrong".
 *
 * Flags are for review. Nothing here pauses a listing or touches a merchant's
 * money -- a thin peer sample would otherwise punish an honest merchant for
 * being the first in their category.
 */

/** How many times a single listing's cost may change in a calendar month before it is flagged. */
export const COGS_EDITS_PER_MONTH_LIMIT = 2;

/** Fewest peers in a category before a comparison means anything. */
const MIN_PEERS_FOR_BENCHMARK = 3;

/**
 * A cost ratio this far from the category's median is flagged. Expressed
 * against cost-as-a-share-of-price, which is comparable across price points in
 * a way that raw cost is not: a $2 coffee and a $200 chair have nothing in
 * common until you look at what share of each is cost.
 */
const RATIO_FLOOR = 0.4;  // cost share under 40% of the category median
const RATIO_CEILING = 1.8; // cost share over 180% of the category median

export type CogsFlagReason =
  | 'COGS_ZERO_ON_PRICED_GOOD'
  | 'COGS_SHARE_BELOW_CATEGORY'
  | 'COGS_SHARE_ABOVE_CATEGORY'
  | 'COGS_EDITED_REPEATEDLY';

interface FlagInput {
  listingId: string;
  reason: CogsFlagReason;
  detail: string;
  suggestedMax: number;
  marketMedian?: number;
}

/**
 * Records a flag for staff, replacing any open flag of the same reason on the
 * same listing so a merchant editing repeatedly does not bury the queue.
 * PriceSentinelFlag.flagReason is a plain string, so these sit alongside the
 * price flags in one review queue rather than in a second place to look.
 */
async function raiseFlag({ listingId, reason, detail, suggestedMax, marketMedian }: FlagInput): Promise<void> {
  await prisma.priceSentinelFlag.updateMany({
    where: { listingId, flagReason: reason, isResolved: false },
    data: { isResolved: true, resolvedAt: new Date() },
  });

  await prisma.priceSentinelFlag.create({
    data: {
      listingId,
      flagReason: reason,
      suggestedMax: new Decimal(suggestedMax.toFixed(2)),
      marketMedian: marketMedian === undefined ? null : new Decimal(marketMedian.toFixed(2)),
    },
  });

  logger.warn('[CogsSentinel] listing flagged for staff review', { listingId, reason, detail });
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

export class CogsSentinelService {
  /**
   * Writes the change to the log and runs the frequency check.
   *
   * Call this AFTER the listing row is updated and only when the cost actually
   * moved. Never throws into the caller: a merchant saving a legitimate edit
   * must not see it fail because the watchdog had a bad day.
   */
  static async recordChange(
    listingId: string,
    merchantId: string,
    previousCogs: number,
    newCogs: number,
    priceAtChange: number,
  ): Promise<void> {
    try {
      await prisma.cogsChangeLog.create({
        data: {
          listingId,
          merchantId,
          previousCogs: new Decimal(previousCogs.toFixed(2)),
          newCogs: new Decimal(newCogs.toFixed(2)),
          priceAtChange: new Decimal(priceAtChange.toFixed(2)),
        },
      });

      await this.checkEditFrequency(listingId, newCogs);
    } catch (err: any) {
      logger.error('[CogsSentinel] failed to record a cost change', { listingId, error: err?.message });
    }
  }

  /**
   * Flags a listing whose cost has been changed more than twice this calendar
   * month. Calendar month, not a rolling 30 days, because that is what a person
   * reviewing it will count -- and it means the limit resets predictably rather
   * than at a different moment for every listing.
   */
  static async checkEditFrequency(listingId: string, currentCogs: number): Promise<void> {
    const now = new Date();
    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));

    const changesThisMonth = await prisma.cogsChangeLog.count({
      where: { listingId, changedAt: { gte: monthStart } },
    });

    if (changesThisMonth > COGS_EDITS_PER_MONTH_LIMIT) {
      await raiseFlag({
        listingId,
        reason: 'COGS_EDITED_REPEATEDLY',
        detail: `${changesThisMonth} cost changes since ${monthStart.toISOString().slice(0, 10)}`,
        // Not a price ceiling: carries the count, because this table's shape
        // predates this check and suggestedMax is its only numeric column.
        suggestedMax: changesThisMonth,
      });
    }
  }

  /**
   * Compares a listing's cost against its category peers, and checks for costs
   * that cannot be right regardless of category.
   *
   * Runs on create and on any cost or price change. Resolves its own open
   * comparison flags when a listing comes back into range, so a merchant who
   * corrects a mistake is not left flagged forever.
   */
  static async checkListing(
    listingId: string,
    price: number,
    cogs: number,
    category: string,
    isClearance: boolean,
  ): Promise<void> {
    try {
      // A priced, non-clearance item with no cost at all. This is the shape
      // that most inflates the nonprofit's apparent share, because net profit
      // becomes the entire discounted price. Clearance is the legitimate case
      // and the listing form already forces cost to zero there.
      if (!isClearance && cogs === 0 && price > 0) {
        await raiseFlag({
          listingId,
          reason: 'COGS_ZERO_ON_PRICED_GOOD',
          detail: `priced at ${price.toFixed(2)} with a declared cost of zero`,
          suggestedMax: 0,
        });
        return;
      }

      if (price <= 0) return;

      const peers = await prisma.productService.findMany({
        where: {
          category,
          isActive: true,
          isClearance: false,
          id: { not: listingId },
          price: { gt: 0 },
        },
        select: { price: true, cogs: true },
      });

      if (peers.length < MIN_PEERS_FOR_BENCHMARK) return;

      const peerRatios = peers
        .map(p => Number(p.cogs) / Number(p.price))
        .filter(r => r > 0 && r < 1);

      if (peerRatios.length < MIN_PEERS_FOR_BENCHMARK) return;

      const medianRatio = median(peerRatios);
      const thisRatio = cogs / price;

      const floor = medianRatio * RATIO_FLOOR;
      const ceiling = medianRatio * RATIO_CEILING;

      if (thisRatio > ceiling) {
        // The direction that costs the nonprofit money: a high declared cost
        // leaves little net profit to take ten percent of.
        await raiseFlag({
          listingId,
          reason: 'COGS_SHARE_ABOVE_CATEGORY',
          detail: `cost is ${(thisRatio * 100).toFixed(0)}% of price; the ${category} median is ${(medianRatio * 100).toFixed(0)}%`,
          suggestedMax: price * ceiling,
          marketMedian: price * medianRatio,
        });
        return;
      }

      if (thisRatio < floor) {
        await raiseFlag({
          listingId,
          reason: 'COGS_SHARE_BELOW_CATEGORY',
          detail: `cost is ${(thisRatio * 100).toFixed(0)}% of price; the ${category} median is ${(medianRatio * 100).toFixed(0)}%`,
          suggestedMax: price * floor,
          marketMedian: price * medianRatio,
        });
        return;
      }

      // Back in range: clear this listing's open comparison flags. Repeated-edit
      // flags are left alone, since coming into range says nothing about how
      // many times the cost was changed to get there.
      await prisma.priceSentinelFlag.updateMany({
        where: {
          listingId,
          isResolved: false,
          flagReason: { in: ['COGS_SHARE_ABOVE_CATEGORY', 'COGS_SHARE_BELOW_CATEGORY', 'COGS_ZERO_ON_PRICED_GOOD'] },
        },
        data: { isResolved: true, resolvedAt: new Date() },
      });
    } catch (err: any) {
      logger.error('[CogsSentinel] check failed', { listingId, error: err?.message });
    }
  }

  /**
   * The admin review queue: open cost flags, newest first, with the listing,
   * the merchant, and that listing's recent cost history so a reviewer can see
   * the pattern without a second request.
   */
  static async getOpenFlags() {
    const flags = await prisma.priceSentinelFlag.findMany({
      where: {
        isResolved: false,
        flagReason: {
          in: [
            'COGS_ZERO_ON_PRICED_GOOD',
            'COGS_SHARE_BELOW_CATEGORY',
            'COGS_SHARE_ABOVE_CATEGORY',
            'COGS_EDITED_REPEATEDLY',
          ],
        },
      },
      orderBy: { createdAt: 'desc' },
      include: {
        listing: {
          select: {
            id: true,
            name: true,
            category: true,
            price: true,
            cogs: true,
            isActive: true,
            merchant: { select: { id: true, businessName: true } },
          },
        },
      },
    });

    const listingIds = flags.map(f => f.listingId);
    const history = listingIds.length
      ? await prisma.cogsChangeLog.findMany({
          where: { listingId: { in: listingIds } },
          orderBy: { changedAt: 'desc' },
          take: 200,
        })
      : [];

    return flags.map(flag => {
      const price = Number(flag.listing.price);
      const cogs = Number(flag.listing.cogs);
      const memberPrice = price * (1 - GC_DISCOUNT_RATE);
      return {
        id: flag.id,
        reason: flag.flagReason,
        raisedAt: flag.createdAt,
        benchmark: flag.marketMedian === null ? null : Number(flag.marketMedian),
        threshold: Number(flag.suggestedMax),
        listing: {
          id: flag.listing.id,
          name: flag.listing.name,
          category: flag.listing.category,
          price,
          cogs,
          isActive: flag.listing.isActive,
          // What this cost means for the cause, which is the point of looking.
          netProfit: Math.round((memberPrice - cogs) * 100) / 100,
          nonprofitShare: Math.round((memberPrice - cogs) * 0.1 * 100) / 100,
        },
        merchant: flag.listing.merchant,
        costHistory: history
          .filter(h => h.listingId === flag.listingId)
          .slice(0, 10)
          .map(h => ({
            at: h.changedAt,
            from: Number(h.previousCogs),
            to: Number(h.newCogs),
            priceAtChange: Number(h.priceAtChange),
          })),
      };
    });
  }
}
