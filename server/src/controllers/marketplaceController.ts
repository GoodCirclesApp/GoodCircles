import { Request, Response } from 'express';
import { prisma } from '../lib/prisma';
import { TransactionService } from '../services/transactionService';
import { AvailabilityService } from '../services/availabilityService';
import { AuthRequest } from '../middleware/authMiddleware';
import { sendCustomerReceiptEmail, sendMerchantOrderEmail } from '../services/emailService';
import { normalizePaymentMethod } from '../lib/paymentMethod';

// Category-based placeholder images using picsum.photos (free, no API key needed)
const CATEGORY_IMAGES: Record<string, string[]> = {
  'Dining': [
    'https://images.unsplash.com/photo-1504674900247-0877df9cc836?w=400&h=400&fit=crop',
    'https://images.unsplash.com/photo-1414235077428-338989a2e8c0?w=400&h=400&fit=crop',
    'https://images.unsplash.com/photo-1540189549336-e6e99c3679fe?w=400&h=400&fit=crop',
    'https://images.unsplash.com/photo-1565299624946-b28f40a0ae38?w=400&h=400&fit=crop',
    'https://images.unsplash.com/photo-1476224203421-9ac39bcb3327?w=400&h=400&fit=crop',
    'https://images.unsplash.com/photo-1567620905732-2d1ec7ab7445?w=400&h=400&fit=crop',
    'https://images.unsplash.com/photo-1482049016688-2d3e1b311543?w=400&h=400&fit=crop',
  ],
  'Home Services': [
    'https://images.unsplash.com/photo-1581578731548-c64695cc6952?w=400&h=400&fit=crop',
    'https://images.unsplash.com/photo-1558618666-fcd25c85f82e?w=400&h=400&fit=crop',
    'https://images.unsplash.com/photo-1621905251189-08b45d6a269e?w=400&h=400&fit=crop',
    'https://images.unsplash.com/photo-1585704032915-c3400ca199e7?w=400&h=400&fit=crop',
    'https://images.unsplash.com/photo-1504328345606-18bbc8c9d7d1?w=400&h=400&fit=crop',
    'https://images.unsplash.com/photo-1513694203232-719a280e022f?w=400&h=400&fit=crop',
  ],
  'Home Maintenance': [
    'https://images.unsplash.com/photo-1581578731548-c64695cc6952?w=400&h=400&fit=crop',
    'https://images.unsplash.com/photo-1558618666-fcd25c85f82e?w=400&h=400&fit=crop',
    'https://images.unsplash.com/photo-1621905251189-08b45d6a269e?w=400&h=400&fit=crop',
    'https://images.unsplash.com/photo-1585704032915-c3400ca199e7?w=400&h=400&fit=crop',
  ],
  'Professional Services': [
    'https://images.unsplash.com/photo-1450101499163-c8848c66ca85?w=400&h=400&fit=crop',
    'https://images.unsplash.com/photo-1507679799987-c73779587ccf?w=400&h=400&fit=crop',
    'https://images.unsplash.com/photo-1521791136064-7986c2920216?w=400&h=400&fit=crop',
    'https://images.unsplash.com/photo-1454165804606-c3d57bc86b40?w=400&h=400&fit=crop',
    'https://images.unsplash.com/photo-1589829545856-d10d557cf95f?w=400&h=400&fit=crop',
    'https://images.unsplash.com/photo-1497215842964-222b430dc094?w=400&h=400&fit=crop',
  ],
  'Groceries': [
    'https://images.unsplash.com/photo-1542838132-92c53300491e?w=400&h=400&fit=crop',
    'https://images.unsplash.com/photo-1488459716781-31db52582fe9?w=400&h=400&fit=crop',
    'https://images.unsplash.com/photo-1506484381205-f7945b8a832e?w=400&h=400&fit=crop',
    'https://images.unsplash.com/photo-1550583724-b2692b85b150?w=400&h=400&fit=crop',
    'https://images.unsplash.com/photo-1543168256-418811576931?w=400&h=400&fit=crop',
  ],
  'Groceries & Staples': [
    'https://images.unsplash.com/photo-1542838132-92c53300491e?w=400&h=400&fit=crop',
    'https://images.unsplash.com/photo-1488459716781-31db52582fe9?w=400&h=400&fit=crop',
    'https://images.unsplash.com/photo-1506484381205-f7945b8a832e?w=400&h=400&fit=crop',
    'https://images.unsplash.com/photo-1550583724-b2692b85b150?w=400&h=400&fit=crop',
  ],
  'Education': [
    'https://images.unsplash.com/photo-1503676260728-1c00da094a0b?w=400&h=400&fit=crop',
    'https://images.unsplash.com/photo-1509062522246-3755977927d7?w=400&h=400&fit=crop',
    'https://images.unsplash.com/photo-1522202176988-66273c2fd55f?w=400&h=400&fit=crop',
    'https://images.unsplash.com/photo-1427504494785-3a9ca7044f45?w=400&h=400&fit=crop',
    'https://images.unsplash.com/photo-1580582932707-520aed937b7b?w=400&h=400&fit=crop',
    'https://images.unsplash.com/photo-1488190211105-8b0e65b80b4e?w=400&h=400&fit=crop',
    'https://images.unsplash.com/photo-1516321318423-f06f85e504b3?w=400&h=400&fit=crop',
  ],
  'Home & Garden': [
    'https://images.unsplash.com/photo-1416879595882-3373a0480b5b?w=400&h=400&fit=crop',
    'https://images.unsplash.com/photo-1585320806297-9794b3e4eeae?w=400&h=400&fit=crop',
    'https://images.unsplash.com/photo-1466692476868-aef1dfb1e735?w=400&h=400&fit=crop',
  ],
  'Gifts': [
    'https://images.unsplash.com/photo-1513885535751-8b9238bd345a?w=400&h=400&fit=crop',
    'https://images.unsplash.com/photo-1549465220-1a8b9238cd48?w=400&h=400&fit=crop',
  ],
  'Activities': [
    'https://images.unsplash.com/photo-1501785888041-af3ef285b470?w=400&h=400&fit=crop',
    'https://images.unsplash.com/photo-1445019980597-93fa8acb246c?w=400&h=400&fit=crop',
  ],
  'Health & Wellness': [
    'https://images.unsplash.com/photo-1544367567-0f2fcb009e0b?w=400&h=400&fit=crop',
    'https://images.unsplash.com/photo-1571019613454-1cb2f99b2d8b?w=400&h=400&fit=crop',
  ],
};

const DEFAULT_IMAGES = [
  'https://images.unsplash.com/photo-1556742049-0cfed4f6a45d?w=400&h=400&fit=crop',
  'https://images.unsplash.com/photo-1472851294608-062f824d29cc?w=400&h=400&fit=crop',
  'https://images.unsplash.com/photo-1441986300917-64674bd600d8?w=400&h=400&fit=crop',
];

function getImageForProduct(category: string, index: number): string {
  const images = CATEGORY_IMAGES[category] || DEFAULT_IMAGES;
  return images[index % images.length];
}

export const searchMarketplace = async (req: Request, res: Response) => {
  const { q, type, category, price_min, price_max, sort, region, page = 1, limit = 20 } = req.query;
  const skip = (Number(page) - 1) * Number(limit);

  try {
    const where: any = { isActive: true };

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
      const discountAmount = price * 0.10;
      const memberPrice = price - discountAmount;
      const cogs = Number(listing.cogs);
      // Net profit is on the discounted (member) price, not gross — matches calculateDistribution.
      const netProfit = memberPrice - cogs;
      const nonprofitShare = netProfit * 0.10;

      return {
        id: listing.id,
        name: listing.name,
        description: listing.description || '',
        price,
        cogs,
        type: listing.type,
        category: listing.category,
        isActive: listing.isActive,
        createdAt: listing.createdAt,
        merchantId: listing.merchantId,
        merchantName: listing.merchant?.businessName || 'Local Merchant',
        imageUrl: getImageForProduct(listing.category, index),
        regionId: listing.merchant?.regionId || undefined,
        latitude: listing.merchant?.latitude ? Number(listing.merchant.latitude) : undefined,
        longitude: listing.merchant?.longitude ? Number(listing.merchant.longitude) : undefined,
        merchant: listing.merchant,
        projectedSavings: {
          originalPrice: price,
          discountAmount: Math.round(discountAmount * 100) / 100,
          memberPrice: Math.round(memberPrice * 100) / 100,
          nonprofitContribution: Math.round(nonprofitShare * 100) / 100,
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
      where: { status: 'COMPLETED', neighborId: req.user.id },
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * limit,
      take: limit,
      include: {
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
    const total = await prisma.transaction.count({ where: { status: 'COMPLETED', neighborId: req.user.id } });
    res.json({ orders, total });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
};

export const getListingDetail = async (req: Request, res: Response) => {
  const { id } = req.params;
  try {
    const listing = await prisma.productService.findUnique({
      where: { id: id as string },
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
    const discountAmount = price * 0.10;
    const memberPrice = price - discountAmount;
    // Net profit is on the discounted (member) price, not gross — matches calculateDistribution.
    const netProfit = memberPrice - cogs;
    const nonprofitShare = netProfit * 0.10;
    const platformFee = netProfit * 0.01;
    const merchantNet = price - discountAmount - nonprofitShare - platformFee;
    const cardProcessingFee = memberPrice * 0.029 + 0.30;

    res.json({
      ...listing,
      merchantName: listing.merchant?.businessName || 'Local Merchant',
      imageUrl: getImageForProduct(listing.category, 0),
      priceBreakdown: {
        originalPrice: price,
        yourDiscount: Math.round(discountAmount * 100) / 100,
        toYourNonprofit: Math.round(nonprofitShare * 100) / 100,
        platformFee: Math.round(platformFee * 100) / 100,
        youPay: Math.round(memberPrice * 100) / 100,
        payWithCard: {
          processingFee: Math.round(cardProcessingFee * 100) / 100,
          total: Math.round((memberPrice + cardProcessingFee) * 100) / 100,
        },
        payWithBalance: {
          processingFee: 0,
          total: Math.round(memberPrice * 100) / 100,
        },
        savingsWithBalance: Math.round(cardProcessingFee * 100) / 100,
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
  const paymentMethod = normalizePaymentMethod(rawPaymentMethod);

  try {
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
        'A card checkout can only include one item at a time right now. Please check out each item separately, or pay from your Circle balance.'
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

      const result = await TransactionService.processTransaction({
        neighborId: req.user.id,
        merchantId: item.merchantId,
        productServiceId: item.productServiceId,
        paymentMethod,
        nonprofitId: await resolveNonprofitId(item.nonprofitId),
        discountWaived: discountWaived || false,
        waivedToInitiativeId,
        discountMode,
        creditsToApply: creditsForItem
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
          quantity: item.quantity,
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
          quantity: item.quantity,
          grossAmount: Number(tx.grossAmount),
          discountAmount: Number(tx.discountAmount ?? 0),
          customerPaid: Number(bd.neighborPays ?? tx.grossAmount),
          cogs: Number(product.cogs ?? 0),
          netProfit: Number(bd.neighborPays ?? tx.grossAmount) - Number(product.cogs ?? 0),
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
    res.status(err?.statusCode ?? 500).json({ error: err.message });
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
