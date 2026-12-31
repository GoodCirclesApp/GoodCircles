import { REFUND_WINDOW_DAYS } from '../services/refundService';
import { Request, Response } from 'express';
import { prisma } from '../lib/prisma';
import { TransactionService, parseQuantity } from '../services/transactionService';
import { logger } from '../utils/logger';
import { publicStock, withPublicStock, releaseCheckout, releaseOwnEarlierAttempts } from '../services/inventoryService';
import { AvailabilityService } from '../services/availabilityService';
import { AuthRequest } from '../middleware/authMiddleware';
import { sendCustomerReceiptEmail, sendMerchantOrderEmail } from '../services/emailService';
import { normalizePaymentMethod } from '../lib/paymentMethod';
import { GC_DISCOUNT_RATE, NONPROFIT_RATE, PLATFORM_RATE, neighborPaysFromTransaction } from '../lib/splitRates';
import { cardPriceFromCashPrice } from '../lib/cardPricing';
import { CASH_PAYMENTS_LOCKED } from '../../../constants';

/**
 * Product imagery comes from the merchant, or it is absent.
 *
 * WHAT THIS REPLACED: a table of 43 stock photo URLs, assigned to every listing
 * as `imageUrl` WITHOUT consulting the listing's own image at all. A merchant who
 * photographed their product never saw that photo in the marketplace; a neighbour
 * saw a professional stock shot and would reasonably take it for the actual item.
 * It was also a visible bug: the chosen photo was keyed on the listing's position
 * in the result set, so one product showed different photos depending on sort,
 * page or filter, while the detail endpoint always passed position 0 -- so the
 * grid and the detail page disagreed about the same product.
 *
 * A listing with no image now returns imageUrl: null and the client renders an
 * honest placeholder. An empty frame is better than someone else's photograph.
 */

export const searchMarketplace = async (req: Request, res: Response) => {
  const { q, type, category, price_min, price_max, sort, region, page = 1, limit = 20 } = req.query;
  const skip = (Number(page) - 1) * Number(limit);

  try {
    // Only approved merchants are publicly visible. Until this filter existed,
    // an unverified merchant's listings were searchable the moment they were
    // created, so "we verify the businesses you buy from" was not true of the
    // storefront. `isVerified` is set only by the admin review endpoint.
    const where: any = { isActive: true, merchant: { isVerified: true } };

    if (q) {
      const searchTerm = String(q);
      where.OR = [
        { name: { contains: searchTerm } },
        { description: { contains: searchTerm } },
        { category: { contains: searchTerm } },
        { merchant: { businessName: { contains: searchTerm } } }
      ];
    }

    if (type) where.type = String(type);
    if (category) where.category = String(category);
    // Spread preserves the isVerified gate above — do not replace this object.
    if (region) where.merchant = { ...where.merchant, regionId: String(region) };

    if (price_min || price_max) {
      where.price = {};
      if (price_min) where.price.gte = Number(price_min);
      if (price_max) where.price.lte = Number(price_max);
    }

    let orderBy: any = { createdAt: 'desc' };
    if (sort === 'price_asc') orderBy = { price: 'asc' };
    else if (sort === 'price_desc') orderBy = { price: 'desc' };
    else if (sort === 'name_asc') orderBy = { name: 'asc' };
    else if (sort === 'newest') orderBy = { createdAt: 'desc' };

    const [listings, total] = await Promise.all([
      prisma.productService.findMany({
        where,
        include: {
          merchant: {
            select: {
              id: true,
              businessName: true,
              isVerified: true,
              regionId: true,
              latitude: true,
              longitude: true,
            }
          }
        },
        skip,
        take: Number(limit),
        orderBy
      }),
      prisma.productService.count({ where })
    ]);

    // Flatten merchant data and add image URLs to match frontend Product interface
    const enrichedListings = listings.map((listing, index) => {
      const price = Number(listing.price);
      // From splitRates, like the detail endpoint below. These were hardcoded
      // 0.10s while getListingDetail used the constants, so the search grid and
      // the product page computed the member price and the nonprofit share from
      // two different sources — the exact drift splitRates exists to prevent,
      // and a shopper would have seen the mismatch before anyone else did.
      const discountAmount = price * GC_DISCOUNT_RATE;
      const memberPrice = price - discountAmount;
      const cogs = Number(listing.cogs);
      // Net profit is on the discounted (member) price, not gross — matches calculateDistribution.
      const netProfit = memberPrice - cogs;
      const nonprofitShare = netProfit * NONPROFIT_RATE;

      // `cogs` is NOT returned. It was, to every caller of this endpoint --
      // signed in or not -- so any shopper could read every merchant's cost of
      // goods straight out of the JSON. It is the merchant's own figure and
      // belongs to them. The client used to recompute the nonprofit's share
      // from it; the share is computed here instead and sent as a figure.
      return {
        id: listing.id,
        name: listing.name,
        description: listing.description || '',
        price,
        type: listing.type,
        category: listing.category,
        isActive: listing.isActive,
        createdAt: listing.createdAt,
        // The product's tax class travels with the product everywhere it is listed.
        // getListingDetail spreads the whole row so it has always carried this; the
        // search grid builds its object field by field and left it out, so a cart
        // assembled from search results had no class to show tax against while the
        // server charged one -- 7% displayed on a grocery item the server bills at
        // 5%. That is the display-versus-charge gap, and the only reason it has not
        // bitten is that nothing has built a cart from this endpoint yet.
        taxClass: listing.taxClass,
        // Sold out, or how few are left. Never the full count.
        stock: publicStock(listing),
        merchantId: listing.merchantId,
        merchantName: listing.merchant?.businessName || 'Local Merchant',
        // The merchant's own photograph, or null -> the client renders a
        // placeholder. Never a stock substitute; see the note at the top of this file.
        imageUrl: listing.imageUrl ?? null,
        regionId: listing.merchant?.regionId || undefined,
        latitude: listing.merchant?.latitude ? Number(listing.merchant.latitude) : undefined,
        longitude: listing.merchant?.longitude ? Number(listing.merchant.longitude) : undefined,
        merchant: listing.merchant,
        projectedSavings: {
          originalPrice: price,
          discountAmount: Math.round(discountAmount * 100) / 100,
          memberPrice: Math.round(memberPrice * 100) / 100,
          nonprofitContribution: Math.round(nonprofitShare * 100) / 100,
        },
        // The shopper-facing split, computed here from the cost rather than
        // handing the cost over for the client to do it.
        splitPreview: {
          toYourNonprofit: Math.round(nonprofitShare * 100) / 100,
          platformFee: Math.round(netProfit * PLATFORM_RATE * 100) / 100,
          toMerchant: Math.round((memberPrice - nonprofitShare - netProfit * PLATFORM_RATE) * 100) / 100,
        }
      };
    });

    res.json({
      listings: enrichedListings,
      pagination: {
        total,
        page: Number(page),
        limit: Number(limit),
        totalPages: Math.ceil(total / Number(limit))
      }
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
};

export const getCategories = async (req: Request, res: Response) => {
  try {
    const categories = await prisma.productService.findMany({
      // Match the storefront: a category that exists only on unapproved or
      // inactive listings would lead the shopper to an empty results page.
      where: { isActive: true, merchant: { isVerified: true } },
      select: { category: true },
      distinct: ['category']
    });
    res.json(categories.map(c => c.category));
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
};

export const listOrders = async (req: AuthRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });

  const page = parseInt(req.query.page as string) || 1;
  const limit = parseInt(req.query.limit as string) || 20;

  try {
    const orders = await prisma.transaction.findMany({
      // Refunded orders stay visible, marked as refunded. They used to vanish.
      where: { status: { in: ['COMPLETED', 'REFUNDED'] }, neighborId: req.user.id },
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * limit,
      take: limit,
      include: {
        refund: { select: { neighborRefund: true, createdAt: true } },
        // Narrowed to drop merchant PII (taxId/EIN, stripeAccountId) and product COGS,
        // which were being leaked to the buyer. The client (Order type / OrderHistoryView)
        // reads none of these; nonprofit.orgName is the only related field consumed.
        merchant: {
          select: {
            id: true,
            businessName: true,
            businessType: true,
            isVerified: true,
            physicalCity: true,
            physicalState: true,
            regionId: true,
          },
        },
        nonprofit: {
          select: {
            id: true,
            orgName: true,
            isVerified: true,
          },
        },
        productService: {
          select: {
            id: true,
            name: true,
            description: true,
            price: true,
            type: true,
            category: true,
            isActive: true,
            merchantId: true,
          },
        },
      }
    });
    const total = await prisma.transaction.count({ where: { status: { in: ['COMPLETED', 'REFUNDED'] }, neighborId: req.user.id } });

    // What the neighbor actually paid is NOT persisted on Transaction, and the
    // receipt was deriving it as `grossAmount * 0.9` -- correct only in
    // PRICE_REDUCTION mode with the discount not waived. For a waived discount
    // or a PLATFORM_CREDITS order the member pays full MSRP, so the receipt was
    // telling them they had received 10% off and paid 90% when they had not.
    // splitRates says every caller must use its one function; the client cannot
    // import it, so the server sends the answer rather than the inputs.
    const withTotals = orders.map((o) => ({
      ...o,
      neighborPays: neighborPaysFromTransaction(o).toNumber(),
      // What the card was actually charged, and the parts that make it up.
      charged: Number(o.amountCharged ?? neighborPaysFromTransaction(o)),
      salesTax: Number(o.taxCollected ?? 0),
      cardCost: Number(o.cardCostUplift ?? 0),
      refundableUntil: new Date((o.completedAt ?? o.createdAt).getTime() + REFUND_WINDOW_DAYS * 86400_000),
      refunded: o.refund ? Number(o.refund.neighborRefund) : null,
      discountApplied:
        !o.discountWaived && o.discountMode === 'PRICE_REDUCTION' ? Number(o.discountAmount) : 0,
    }));

    res.json({ orders: withTotals, total });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
};

export const getListingDetail = async (req: Request, res: Response) => {
  const { id } = req.params;
  try {
    const listing = await prisma.productService.findFirst({
      // findFirst, not findUnique: the merchant must be approved for this
      // listing to be publicly readable, and findUnique cannot filter on a
      // relation. An unapproved merchant's listing is indistinguishable from
      // one that does not exist.
      where: { id: id as string, merchant: { isVerified: true } },
      include: {
        merchant: {
          select: {
            id: true,
            businessName: true,
            isVerified: true,
            regionId: true,
            latitude: true,
            longitude: true,
          }
        }
      }
    });
    if (!listing) return res.status(404).json({ error: 'Listing not found' });

    const price = Number(listing.price);
    const cogs = Number(listing.cogs);
    // Rates are imported, never re-typed: this preview previously carried its own
    // copies of the discount, nonprofit, platform and card rates, which is exactly
    // the drift the splitRates load-time guard exists to prevent.
    const discountAmount = price * GC_DISCOUNT_RATE;
    const memberPrice = price - discountAmount;
    // Net profit is on the discounted (member) price, not gross — matches calculateDistribution.
    const netProfit = memberPrice - cogs;
    const nonprofitShare = netProfit * NONPROFIT_RATE;
    const platformFee = netProfit * PLATFORM_RATE;
    const merchantNet = price - discountAmount - nonprofitShare - platformFee;
    // The card price is the POSTED price, and the cash price is a discount from it.
    //
    // This ordering is not cosmetic. Card network rules distinguish a surcharge
    // from a cash discount by which price is posted: posting the cash price and
    // adding a fee for card is a surcharge, and surcharges are capped at 3% in
    // the US, may never be applied to debit cards, and MUST be returned in full
    // on a refund. Posting the card price and discounting for cash is neither,
    // so none of those apply -- and the non-refundable card cost the refund
    // policy relies on is only defensible in this shape.
    //
    // The fee is derived with cardPriceFromCashPrice, the same function checkout
    // charges from. The old `memberPrice * PCT + FIXED` under-quoted by about
    // nine cents, because recovering a percentage fee requires grossing up, not
    // adding. A posted price that differs from the charged price is its own
    // problem once the posted price is the card one.
    const cardTotal = cardPriceFromCashPrice(memberPrice).toNumber();
    const cardProcessingFee = Number((cardTotal - memberPrice).toFixed(2));

    // `...listing` spread the whole database row, cogs included, to anyone who
    // opened a product page. The fields a product page needs are named instead.
    const { cogs: _cogs, ...listingWithoutCost } = listing as typeof listing & { cogs: unknown };
    res.json({
      ...withPublicStock(listingWithoutCost),
      merchantName: listing.merchant?.businessName || 'Local Merchant',
      imageUrl: listing.imageUrl ?? null,
      priceBreakdown: {
        originalPrice: price,
        yourDiscount: Math.round(discountAmount * 100) / 100,
        toYourNonprofit: Math.round(nonprofitShare * 100) / 100,
        platformFee: Math.round(platformFee * 100) / 100,

        // THE POSTED PRICE. This is the figure a product page shows as the
        // price. Everything else on this object describes a discount from it.
        youPay: cardTotal,

        payWithCard: {
          processingFee: cardProcessingFee,
          total: cardTotal,
        },
        // payWithBalance / savingsWithBalance described paying from a custodial
        // balance, removed on 22 December 2026. Cash is the remaining way to
        // pay the lower price, and it is settled in person.
        // Not offered while cash is locked: a price nobody can pay is not a price.
        ...(CASH_PAYMENTS_LOCKED ? {} : {
          payWithCash: {
            processingFee: 0,
            total: Math.round(memberPrice * 100) / 100,
          },
          savingsWithCash: cardProcessingFee,
        }),

        // What a refund returns, stated before the buyer pays rather than
        // discovered afterwards. Stripe's dispute guidance asks for the refund
        // policy as it appeared AT CHECKOUT, so these figures have to be on the
        // page the buyer sees, not only in the terms.
        refundTerms: {
          basis: 'price before card processing',
          refundIfReturned: Math.round((memberPrice - nonprofitShare) * 100) / 100,
          nonRefundable: {
            nonprofitContribution: Math.round(nonprofitShare * 100) / 100,
            cardCost: cardProcessingFee,
          },
          summary:
            `If you return this, we refund the price before card processing, less your nonprofit contribution: ` +
            `$${(memberPrice - nonprofitShare).toFixed(2)}. Your $${nonprofitShare.toFixed(2)} ` +
            `contribution has already gone to the nonprofit you elected and is not returned, ` +
            `and the $${cardProcessingFee.toFixed(2)} card cost is not returned.`,
        },
      }
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
};

export const getAvailability = async (req: Request, res: Response) => {
  const { id } = req.params;
  const date = req.query.date;

  if (typeof date !== 'string') {
    return res.status(400).json({ error: 'Date query parameter is required (YYYY-MM-DD)' });
  }

  try {
    const listingId: string = id as string;
    const dateStr: string = date as string;

    // Same gate as the detail endpoint: no slots for a merchant who has not
    // been approved, or a booking could be taken against one.
    const bookable = await prisma.productService.findFirst({
      where: { id: listingId, isActive: true, merchant: { isVerified: true } },
      select: { id: true },
    });
    if (!bookable) {
      return res.status(404).json({ error: 'Listing not found' });
    }

    const slots = await AvailabilityService.getAvailableSlots(listingId, dateStr);
    res.json({ date: dateStr, slots });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
};

export const checkout = async (req: AuthRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });
  const { items, paymentMethod: rawPaymentMethod, discountWaived, waivedToInitiativeId, creditsToApply = 0 } = req.body;

  // Normalize to a settlement method. This mapped ONLY 'BALANCE' -> 'INTERNAL'
  // and passed everything else through, so the frontend's 'CARD' matched
  // neither branch in TransactionService: no payment was attempted and the row
  // was still written COMPLETED. Card checkout gave the goods away. An
  // unrecognised method is now a 400, never a silent free sale.
  try {
    const paymentMethod = normalizePaymentMethod(rawPaymentMethod);
    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ error: 'Your basket is empty.' });
    }
    const results = [];
    // Set when a deferred card sale produced a payment page. Without returning
    // this the neighbor was never sent to pay at all.
    let checkoutUrl: string | undefined;
    const user = await prisma.user.findUnique({ where: { id: req.user.id } });
    const defaultNonprofitId = user?.electedNonprofitId;
    const discountMode = user?.discountMode as 'PRICE_REDUCTION' | 'PLATFORM_CREDITS' || 'PRICE_REDUCTION';
    let remainingCredits = creditsToApply;

    // Resolve the nonprofit: item-level choice, else the neighbor's elected org.
    //
    // This previously fell back to `findFirst({ isVerified: true })` -- an
    // ARBITRARY nonprofit -- whenever neither id resolved. The neighbor's
    // charitable 10% would be routed to an organization they never chose, and
    // the receipt email would then name that organization as though they had.
    // On a platform whose entire premise is that the neighbor decides where
    // their contribution goes, quietly substituting the recipient is worse
    // than refusing the sale. So refuse the sale.
    const resolveNonprofitId = async (itemNonprofitId?: string): Promise<string> => {
      if (itemNonprofitId) {
        const chosen = await prisma.nonprofit.findUnique({
          where: { id: itemNonprofitId },
          select: { id: true },
        });
        if (!chosen) {
          const err: any = new Error('The nonprofit chosen for this item could not be found. Please choose another.');
          err.statusCode = 400;
          throw err;
        }
        return chosen.id;
      }
      if (defaultNonprofitId) {
        const elected = await prisma.nonprofit.findUnique({
          where: { id: defaultNonprofitId },
          select: { id: true },
        });
        if (elected) return elected.id;
      }
      const err: any = new Error('Please elect a nonprofit before checkout.');
      err.statusCode = 400;
      throw err;
    };

    // One Stripe session is created per transaction, and this loop creates one
    // transaction per cart ITEM -- so a multi-item card cart would produce
    // several payment pages when the neighbor can only pay one. The rest would
    // sit PENDING forever. The processor's 30c is also per CHARGE, so N charges
    // for one cart overpays fixed fees N times.
    //
    // Refuse it rather than half-collect it. Single-charge-per-cart (one
    // transaction per merchant sharing a transfer_group) is the real fix and is
    // scoped in docs/HELD-MIGRATION-card-uplift.md. Wallet carts are unaffected:
    // they settle in-process with no processor and no payment page.
    if (paymentMethod === 'STRIPE' && items.length > 1) {
      const err: any = new Error(
        'Each item is paid for separately for now. Choose one item, pay for it, then come back for the next. Your basket is saved.'
      );
      err.statusCode = 400;
      throw err;
    }

    for (const item of items) {
      // Offer whatever credit is left to this item. The split clamps it to what
      // the item can absorb, and we decrement by the amount ACTUALLY applied --
      // so a $50 credit against a $15 first item carries $35 to the next item
      // instead of being dropped on the floor.
      const creditsForItem = remainingCredits;

      await releaseOwnEarlierAttempts(req.user.id, item.productServiceId);

      const result = await TransactionService.processTransaction({
        neighborId: req.user.id,
        merchantId: item.merchantId,
        productServiceId: item.productServiceId,
        paymentMethod,
        nonprofitId: await resolveNonprofitId(item.nonprofitId),
        discountWaived: discountWaived || false,
        waivedToInitiativeId,
        discountMode,
        creditsToApply: creditsForItem,
        quantity: parseQuantity(item.quantity),
      });
      const { transaction: tx, breakdown: bd } = result;
      if ((result as any).stripeUrl) checkoutUrl = (result as any).stripeUrl;

      const creditsUsed = Number(bd?.appliedCredits ?? 0);
      remainingCredits = Math.max(0, remainingCredits - (Number.isFinite(creditsUsed) ? creditsUsed : 0));

      // Send emails (non-blocking)
      const neighbor = await prisma.user.findUnique({
        where: { id: req.user.id }
      });
      const merchant = await prisma.merchant.findUnique({
        where: { id: item.merchantId },
        include: { user: true }
      });
      const product = await prisma.productService.findUnique({
        where: { id: item.productServiceId }
      });
      const nonprofit = await prisma.nonprofit.findUnique({
        where: { id: tx.nonprofitId }
      });

      // Receipts and merchant order notifications are SETTLEMENT events. For a
      // deferred card sale the webhook sends both after payment, so sending
      // them here too would tell the merchant to fulfil an unpaid order and
      // double-send once it is paid.
      if (tx.status === 'COMPLETED' && neighbor && merchant?.user && product && nonprofit) {
        // Send customer receipt
        sendCustomerReceiptEmail({
          customerEmail: neighbor.email,
          customerFirstName: neighbor.firstName || 'Customer',
          merchantName: merchant.businessName,
          productName: product.name,
          quantity: parseQuantity(item.quantity),
          grossAmount: Number(tx.grossAmount),
          discountAmount: Number(tx.discountAmount ?? 0),
          customerPaid: Number(bd.neighborPays ?? tx.grossAmount),
          nonprofitShare: Number(tx.nonprofitShare),
          nonprofitName: nonprofit.orgName,
          platformFee: Number(tx.platformFee),
          transactionId: tx.id
        }).catch(err => console.error('[Checkout] Failed to send customer receipt:', err));

        // Send merchant order notification
        sendMerchantOrderEmail({
          merchantEmail: merchant.user.email,
          merchantName: merchant.businessName,
          businessName: merchant.businessName,
          customerFirstName: neighbor.firstName || 'Customer',
          customerLastName: neighbor.lastName || '',
          customerEmail: neighbor.email,
          paymentMethod: rawPaymentMethod,
          productName: product.name,
          quantity: parseQuantity(item.quantity),
          grossAmount: Number(tx.grossAmount),
          discountAmount: Number(tx.discountAmount ?? 0),
          customerPaid: Number(bd.neighborPays ?? tx.grossAmount),
          cogs: Number(product.cogs ?? 0) * parseQuantity(item.quantity),
          netProfit: Number(bd.neighborPays ?? tx.grossAmount) - Number(product.cogs ?? 0) * parseQuantity(item.quantity),
          nonprofitShare: Number(tx.nonprofitShare),
          nonprofitName: nonprofit.orgName,
          platformFee: Number(tx.platformFee),
          merchantNet: Number(tx.merchantNet),
          fulfillmentMethod: rawPaymentMethod === 'INTERNAL' ? 'Circle Wallet' : 'Card Payment',
          transactionId: tx.id
        }).catch(err => console.error('[Checkout] Failed to send merchant order email:', err));
      }

      results.push({
        id:                 tx.id,
        date:               tx.createdAt,
        createdAt:          tx.createdAt,
        items:              [],
        totalMsrp:          Number(tx.grossAmount),
        totalDiscount:      Number(tx.discountAmount ?? 0),
        subtotal:           Number(tx.grossAmount),
        tax:                0,
        cardFee:            0,
        totalPaid:          Number(bd.neighborPays ?? tx.grossAmount),
        grossAmount:        Number(tx.grossAmount),
        status:             tx.status,
        paymentMethod:      rawPaymentMethod,
        selectedNonprofitId: tx.nonprofitId,
        nonprofitShare:     Number(tx.nonprofitShare),
        platformFee:        Number(tx.platformFee),
        neighborId:         tx.neighborId,
        neighborName:       '',
        communityId:        tx.neighborId,
        accounting: {
          grossProfit:    Number(tx.discountAmount ?? 0),
          donationAmount: Number(tx.nonprofitShare),
          platformFee:    Number(tx.platformFee),
          merchantNet:    Number(tx.merchantNet),
          totalCogs:      0,
          feesSaved:      0,
        },
      });
    }

    // Do not claim success for a sale that has not been paid for. A deferred
    // card sale is awaiting payment and the neighbor must be sent to
    // checkoutUrl; the webhook settles it from there.
    const awaitingPayment = results.some((r: any) => r.status === 'PENDING');
    res.status(201).json({
      message: awaitingPayment ? 'Awaiting payment' : 'Checkout successful',
      awaitingPayment,
      checkoutUrl,
      orders: results
    });
  } catch (err: any) {
    // Honour a deliberate status: an unelected or unknown nonprofit is the
    // neighbor's to correct (400), not an internal failure.
    if (!err?.statusCode) {
      logger.error('[Checkout] could not start', { userId: req.user.id, detail: err?.stack ?? String(err) });
      // Never show a shopper an internal message. It means nothing to them and
      // the one thing they need to know is whether money moved.
      return res.status(500).json({
        error: 'We could not start the payment. You have not been charged and your basket is saved. Please try again in a moment.',
      });
    }
    res.status(err.statusCode).json({ error: String(err.message).replace(/^[A-Z_]+: /, '') });
  }
};

/**
 * What happened to a payment, for the page the shopper lands on after Stripe.
 *
 * Only ever answers the buyer about their own order. The webhook settles the
 * sale and can arrive a second or two after the shopper does, so PENDING here
 * means "not confirmed yet", never "failed".
 */
export const getCheckoutStatus = async (req: AuthRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });
  const sessionId = String(req.query.session_id ?? '');
  if (!/^cs_[A-Za-z0-9_]+$/.test(sessionId)) return res.status(400).json({ error: 'Unknown payment.' });
  try {
    const tx = await prisma.transaction.findFirst({
      where: { stripeCheckoutSessionId: sessionId, neighborId: req.user.id },
      select: {
        id: true, status: true, amountCharged: true, nonprofitShare: true, productServiceId: true,
        productService: { select: { name: true } },
        merchant: { select: { businessName: true } },
        nonprofit: { select: { orgName: true } },
      },
    });
    if (!tx) return res.status(404).json({ error: 'We could not find that order.' });
    res.json({
      status: tx.status,
      productServiceId: tx.productServiceId,
      productName: tx.productService.name,
      merchantName: tx.merchant.businessName,
      nonprofitName: tx.nonprofit.orgName,
      amountCharged: Number(tx.amountCharged ?? 0),
      nonprofitShare: Number(tx.nonprofitShare),
    });
  } catch {
    res.status(500).json({ error: 'We could not check that order just now.' });
  }
};

/**
 * The shopper backed out of the payment page. Closes it and puts anything set
 * aside for them back on the shelf now, rather than half an hour from now.
 */
export const releaseMyCheckout = async (req: AuthRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const mine = await prisma.transaction.findFirst({
      // A booked service is cancelled through the booking, not here.
      where: { id: String(req.params.id), neighborId: req.user.id, booking: { is: null } },
      select: { id: true },
    });
    if (!mine) return res.status(404).json({ error: 'We could not find that order.' });
    res.json({ result: await releaseCheckout(mine.id) });
  } catch {
    // Not the shopper's problem: the sweep closes it shortly.
    res.status(202).json({ result: 'unknown' });
  }
};

/**
 * Public, verified merchants for the neighbor-facing "Meet Our Merchants"
 * section.
 *
 * That section used to render a hardcoded array of invented merchants --
 * fabricated owner names, fabricated quotes, specific dollar claims
 * ("$4,200+ contributed to Community Food Bank") and stock photographs of real
 * people presented as business owners. None of it was real, and it survived
 * the mock-data sweep. On a platform whose entire proposition is that the
 * money goes where it says it goes, invented testimonials with invented impact
 * figures are not placeholder copy; they are the one thing that must never
 * ship.
 *
 * This returns only what is true and already public about a real merchant,
 * plus the contribution figure computed from settled transactions. The field
 * selection mirrors listOrders deliberately: no taxId, no stripeAccountId, no
 * street address, no coordinates, no user record.
 *
 * Only verified merchants with at least one active listing appear, so the
 * section never shows a neighbor somebody they cannot actually buy from.
 * The sample is shuffled on each request so the same few merchants do not
 * permanently own the slot as the roster grows.
 */
export const getFeaturedMerchants = async (req: Request, res: Response) => {
  const limit = Math.min(parseInt(req.query.limit as string) || 6, 24);

  try {
    const candidates = await prisma.merchant.findMany({
      where: { isVerified: true, listings: { some: { isActive: true } } },
      select: {
        id: true,
        businessName: true,
        businessType: true,
        physicalCity: true,
        physicalState: true,
        onboardedAt: true,
        createdAt: true,
        _count: { select: { listings: true } },
      },
      // Bounded so the shuffle stays cheap; far more than any plausible limit.
      take: 60,
    });

    if (candidates.length === 0) {
      return res.json({ merchants: [], total: 0 });
    }

    // Real contribution per merchant, from SETTLED sales only. PENDING and
    // ABANDONED rows are excluded, so this can never overstate impact.
    const raised = await prisma.transaction.groupBy({
      by: ['merchantId'],
      where: { status: 'COMPLETED', merchantId: { in: candidates.map((m) => m.id) } },
      _sum: { nonprofitShare: true },
    });
    const raisedBy = new Map(
      raised.map((r) => [r.merchantId, Number(r._sum.nonprofitShare ?? 0)])
    );

    // Fisher-Yates: an unbiased shuffle, unlike sort(() => Math.random() - 0.5).
    for (let i = candidates.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [candidates[i], candidates[j]] = [candidates[j], candidates[i]];
    }

    res.json({
      merchants: candidates.slice(0, limit).map((m) => ({
        id: m.id,
        businessName: m.businessName,
        businessType: m.businessType,
        city: m.physicalCity,
        state: m.physicalState,
        joinedAt: m.onboardedAt ?? m.createdAt,
        listingCount: m._count.listings,
        contributedToNonprofits: raisedBy.get(m.id) ?? 0,
      })),
      total: candidates.length,
    });
  } catch (err: any) {
    res.status(err?.statusCode ?? 500).json({ error: err.message });
  }
};
