import { localInstant, storedDay } from '../utils/localTime';
import { parseCount } from '../services/inventoryService';
import { Response } from 'express';
import { prisma } from '../lib/prisma';
import { REFUND_WINDOW_DAYS } from '../services/refundService';
import { AuthRequest } from '../middleware/authMiddleware';
import { z } from 'zod';
import { createConnectAccount, createAccountLink, getAccountReadiness,
  classifyAccountLookupError,
  inspectStoredAccount,
} from '../services/stripeService';
import { AvailabilityService } from '../services/availabilityService';
import { BookingService } from '../services/bookingService';

import { CreditService } from '../services/creditService';
import { CogsSentinelService } from '../services/cogsSentinelService';
import { PriceSentinelService } from '../services/priceSentinelService';
import { TransactionService } from '../services/transactionService';
import { MarginCopilotService } from '../services/marginCopilotService';
import { logger } from '../utils/logger';
import { GC_DISCOUNT_RATE } from '../lib/splitRates';
import { CoopService } from '../services/coopService';
import { SupplyChainService } from '../services/supplyChainService';
import { toJson } from '../lib/decimalJson';
import { suggestedTaxClass } from '../lib/salesTax';
import { CASH_LOCKED_MESSAGE } from '../../../constants';



const merchantProfileSchema = z.object({
  businessName: z.string().min(2).optional(),
  description: z.string().optional(),
  category: z.string().optional(),
  creditAcceptance: z.boolean().optional(),
  maxCreditPercentage: z.number().min(0).max(100).optional(),
});

export const getProfile = async (req: AuthRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });

  try {
    const merchant = await prisma.merchant.findUnique({
      where: { userId: req.user.id },
      include: {
        user: {
          select: {
            email: true,
            firstName: true,
            lastName: true,
          }
        }
      }
    });
    if (!merchant) return res.status(404).json({ error: 'Merchant profile not found' });

    // Check eligibility for credit acceptance
    const eligibility = await CreditService.isMerchantEligible(merchant.id);

    res.json({
      ...merchant,
      isCreditEligible: eligibility.eligible
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
};

export const updateProfile = async (req: AuthRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });

  try {
    const data = merchantProfileSchema.parse(req.body);
    const merchant = await prisma.merchant.findUnique({ where: { userId: req.user.id } });
    if (!merchant) return res.status(404).json({ error: 'Merchant profile not found' });

    // If trying to enable credit acceptance, check eligibility
    if (data.creditAcceptance === true) {
      const eligibility = await CreditService.isMerchantEligible(merchant.id);
      if (!eligibility.eligible) {
        return res.status(403).json({ error: eligibility.reason || 'Merchant is not yet eligible for credit acceptance (Co-op activation required)' });
      }
    }

    const { creditAcceptance, ...otherData } = data;
    const updateData: any = { ...otherData };
    if (creditAcceptance !== undefined) {
      updateData.creditAcceptance = creditAcceptance ? 'FULL' : 'NONE';
    }

    const updated = await prisma.merchant.update({
      where: { id: merchant.id },
      data: updateData
    });

    res.json(updated);
  } catch (err: any) {
    if (err instanceof z.ZodError) return res.status(400).json({ error: err.issues });
    res.status(500).json({ error: err.message });
  }
};

// Imported rather than re-typed; splitRates is the single source of truth.
const MEMBER_DISCOUNT_RATE = GC_DISCOUNT_RATE;
const MARGIN_ERROR = 'Price must yield positive margin after the 10% member discount (price × 0.9 must exceed COGS)';
const CLEARANCE_COGS_ERROR = 'Clearance listings must have COGS set to 0 (cost is treated as sunk)';

const listingSchema = z.object({
  name: z.string().min(3),
  description: z.string().optional(),
  price: z.number().positive(),
  cogs: z.number().nonnegative().default(0),
  isClearance: z.boolean().optional().default(false),
  type: z.enum(['PRODUCT', 'SERVICE']),
  category: z.string(),
  // Sales tax treatment. Accepted here because without it the column was
  // unreachable: the tax engine read `taxClass` while nothing in the product
  // form or this API could set it, so every listing stayed STANDARD and a farm
  // stand's eggs were charged 7% where 5% is owed, with no way to correct it.
  //
  // Omitted means "work it out from the category" rather than "standard rate",
  // so an existing client that does not send the field still gets a sensible
  // class instead of silently over-charging food.
  taxClass: z.enum(['STANDARD', 'GROCERY', 'EXEMPT']).optional(),
  isActive: z.boolean().optional().default(true),
  // The merchant's own item code. Blank means none.
  sku: z.string().trim().max(100).nullish().transform(v => v || null).optional(),
  // A merchant's own photograph. https only, so a page shown to neighbours cannot
  // be made to load mixed content or an arbitrary scheme. Blank means "no photo",
  // which renders the placeholder rather than a borrowed stock image.
  imageUrl: z
    .union([
      z.literal('').transform(() => undefined),
      z.string().trim().max(2048).url().startsWith('https://', {
        message: 'Image URL must start with https://',
      }),
    ])
    .optional(),
})
  .refine(
    data => !data.isClearance || data.cogs === 0,
    { message: CLEARANCE_COGS_ERROR, path: ['cogs'] }
  )
  .refine(
    data => data.price * (1 - MEMBER_DISCOUNT_RATE) > data.cogs,
    { message: MARGIN_ERROR, path: ['price'] }
  );

export const createListing = async (req: AuthRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });

  try {
    const data = listingSchema.parse(req.body);
    // How many there are, for a merchant who wants the count kept. Only on a new
    // listing: afterwards it changes on the Inventory screen, where a sale in
    // progress is accounted for. Omitted means no limit.
    const opening = data.type === 'PRODUCT' && req.body.stockQuantity !== undefined && req.body.stockQuantity !== null
      ? parseCount(req.body.stockQuantity)
      : null;
    const merchant = await prisma.merchant.findUnique({ where: { userId: req.user.id } });
    if (!merchant) return res.status(404).json({ error: 'Merchant profile not found' });

    const listing = await prisma.productService.create({
      data: {
        ...data,
        merchantId: merchant.id,
        ...(opening === null ? {} : { trackStock: true, stockQuantity: opening }),
        // A merchant who did not choose gets the class their category suggests,
        // which is right far more often than a blanket STANDARD and is visible
        // in the form for them to correct. Only a suggestion -- the category is
        // a string a merchant typed, so it is never treated as authority.
        taxClass: data.taxClass ?? suggestedTaxClass(data.category),
      },
    });

    if (opening !== null) {
      await prisma.stockMovement.create({
        data: { productServiceId: listing.id, merchantId: merchant.id, change: opening, balanceAfter: opening, reason: 'COUNT', note: 'Opening count' },
      });
    }

    // Non-blocking sentinel checks. Both are deliberately fire-and-forget: a
    // merchant saving a legitimate listing must not have it fail because a
    // watchdog query did.
    PriceSentinelService.checkListing(listing.id, data.price, data.category).catch(() => {});
    CogsSentinelService.checkListing(
      listing.id, data.price, data.cogs, data.category, data.isClearance ?? false,
    ).catch(() => {});

    res.status(201).json(listing);
  } catch (err: any) {
    if (err instanceof z.ZodError) return res.status(400).json({ error: err.issues });
    if (err?.code === 'P2002') return res.status(409).json({ error: 'You already use that item code on another item.' });
    if (err?.statusCode) return res.status(err.statusCode).json({ error: err.message });
    res.status(500).json({ error: err.message });
  }
};

export const getMyListings = async (req: AuthRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });

  try {
    const merchant = await prisma.merchant.findUnique({ where: { userId: req.user.id } });
    if (!merchant) return res.status(404).json({ error: 'Merchant profile not found' });

    const listings = await prisma.productService.findMany({
      where: { merchantId: merchant.id }
    });

    /**
     * Decimal columns serialise to STRINGS in JSON, and this used to hand back
     * the raw rows. The merchant's own listings screen called price.toFixed(2)
     * on that string, threw "price.toFixed is not a function", and the error
     * boundary replaced the whole merchant portal with "Oops! Something went
     * wrong."
     *
     * It was invisible for as long as nobody had a listing: with none, the
     * screen renders its empty state and never touches price. The first
     * listing any merchant created would have broken the screen they created
     * it from -- found on 24 December by creating one.
     *
     * The public marketplace endpoint already converts these; this one is now
     * consistent with it. cogs stays, because a merchant may see their own cost.
     */
    res.json(listings.map(l => ({
      ...l,
      price: Number(l.price),
      cogs: Number(l.cogs),
    })));
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
};

export const updateListing = async (req: AuthRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });
  const id = req.params.id as string;

  try {
    const data = listingSchema.partial().parse(req.body);
    const merchant = await prisma.merchant.findUnique({ where: { userId: req.user.id } });
    if (!merchant) return res.status(404).json({ error: 'Merchant profile not found' });

    const listing = await prisma.productService.findFirst({
      where: { id, merchantId: merchant.id }
    });
    if (!listing) return res.status(404).json({ error: 'Listing not found or unauthorized' });

    const mergedPrice = data.price ?? Number(listing.price);
    const mergedCogs = data.cogs ?? Number(listing.cogs);
    const mergedIsClearance = data.isClearance ?? listing.isClearance;

    if (mergedIsClearance && mergedCogs !== 0) {
      return res.status(400).json({ error: CLEARANCE_COGS_ERROR });
    }
    if (mergedPrice * (1 - MEMBER_DISCOUNT_RATE) <= mergedCogs) {
      return res.status(400).json({ error: MARGIN_ERROR });
    }

    const updated = await prisma.productService.update({
      where: { id },
      // A service has no shelf. Left on, an old count of zero would show it as sold out.
      data: { ...data, ...(data.type === 'SERVICE' ? { trackStock: false } : {}) },
    });

    const finalPrice = data.price ?? Number(listing.price);
    const finalCategory = data.category ?? listing.category;

    // Re-check the price sentinel whenever price or category changes
    if (data.price !== undefined || data.category !== undefined) {
      PriceSentinelService.checkListing(id, finalPrice, finalCategory).catch(() => {});
    }

    // Cost of goods decides the nonprofit's share -- the split is taken on net
    // profit, so raising a declared cost quietly shrinks what the cause
    // receives while the shelf price and every figure a shopper sees stay the
    // same. Record every change to it, and re-check the listing when the cost
    // or the price moves, since it is the RATIO of the two that is judged.
    const previousCogs = Number(listing.cogs);
    if (data.cogs !== undefined && data.cogs !== previousCogs) {
      CogsSentinelService.recordChange(id, merchant.id, previousCogs, data.cogs, finalPrice).catch(() => {});
    }
    if (data.cogs !== undefined || data.price !== undefined || data.category !== undefined) {
      CogsSentinelService.checkListing(
        id, finalPrice, mergedCogs, finalCategory, mergedIsClearance,
      ).catch(() => {});
    }

    res.json(toJson(updated));
  } catch (err: any) {
    if (err instanceof z.ZodError) return res.status(400).json({ error: err.issues });
    if (err?.code === 'P2002') return res.status(409).json({ error: 'You already use that item code on another item.' });
    if (err?.statusCode) return res.status(err.statusCode).json({ error: err.message });
    res.status(500).json({ error: err.message });
  }
};

export const deleteListing = async (req: AuthRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });
  const id = req.params.id as string;

  try {
    const merchant = await prisma.merchant.findUnique({ where: { userId: req.user.id } });
    if (!merchant) return res.status(404).json({ error: 'Merchant profile not found' });

    const listing = await prisma.productService.findFirst({
      where: { id, merchantId: merchant.id }
    });
    if (!listing) return res.status(404).json({ error: 'Listing not found or unauthorized' });

    await prisma.productService.update({
      where: { id },
      // The item code is freed so it can go on a replacement listing.
      data: { isActive: false, sku: null }
    });
    res.json({ message: 'Listing deactivated' });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
};

export const getTransactionHistory = async (req: AuthRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });

  try {
    const merchant = await prisma.merchant.findUnique({ where: { userId: req.user.id } });
    if (!merchant) return res.status(404).json({ error: 'Merchant profile not found' });

    const transactions = await prisma.transaction.findMany({
      // The dashboard adds these up, so refunds are only included when asked for.
      where: { status: req.query.refunds === '1' ? { in: ['COMPLETED', 'REFUNDED'] } : 'COMPLETED', merchantId: merchant.id },
      orderBy: { createdAt: 'desc' },
      include: {
        refund: { select: { neighborRefund: true, reason: true, createdAt: true, initiatedBy: true } },
        productService: { select: { name: true, type: true } },
        nonprofit: { select: { orgName: true } },
        // The merchant has to know who the sale was for in order to fulfil it.
        // Name only: there is no shipping address on a Transaction, and nothing
        // here needs the buyer's email.
        neighbor: { select: { firstName: true, lastName: true } },
        booking: { select: { id: true, scheduledDate: true, scheduledTime: true, status: true } },
      }
    });

    // Prisma Decimal serialises to a STRING in JSON. Returning raw rows is what
    // broke the merchant's listings screen on 24 December (price.toFixed is not a
    // function), so every money field is converted here rather than trusted to
    // whatever the caller does with it.
    res.json(transactions.map(({ refund, ...t }) => ({
      ...t,
      refund: refund && { amount: Number(refund.neighborRefund), reason: refund.reason, at: refund.createdAt, byYou: refund.initiatedBy === req.user!.id },
      refundableUntil: new Date((t.completedAt ?? t.createdAt).getTime() + REFUND_WINDOW_DAYS * 86400_000),
      grossAmount: Number(t.grossAmount),
      discountAmount: Number(t.discountAmount),
      nonprofitShare: Number(t.nonprofitShare),
      platformFee: Number(t.platformFee),
      merchantNet: Number(t.merchantNet),
      appliedCredits: Number(t.appliedCredits),
      neighborPays: t.neighborPays === null ? null : Number(t.neighborPays),
      amountCharged: t.amountCharged === null ? null : Number(t.amountCharged),
      cardCostUplift: t.cardCostUplift === null ? null : Number(t.cardCostUplift),
      processorFeeActual: t.processorFeeActual === null ? null : Number(t.processorFeeActual),
    })));
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
};

export const getImpactSummary = async (req: AuthRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });

  try {
    const merchant = await prisma.merchant.findUnique({ where: { userId: req.user.id } });
    if (!merchant) return res.status(404).json({ error: 'Merchant profile not found' });

    const aggregates = await prisma.transaction.aggregate({
      where: { status: 'COMPLETED', merchantId: merchant.id },
      _sum: {
        grossAmount: true,
        nonprofitShare: true,
        platformFee: true,
        merchantNet: true
      },
      _count: { id: true }
    });

    res.json(aggregates);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
};

export const setupStripe = async (req: AuthRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });

  try {
    let merchant = await prisma.merchant.findUnique({ where: { userId: req.user.id } });
    if (!merchant) return res.status(404).json({ error: 'Merchant profile not found' });

    if (!merchant.stripeAccountId) {
      // From the database, not the token: the access token carries no email.
      const owner = await prisma.user.findUnique({
        where: { id: req.user.id },
        select: { email: true },
      });
      if (!owner?.email) {
        return res.status(409).json({
          error: 'We could not find an email address on your account, and Stripe requires one. Please contact support@goodcircles.org.',
        });
      }
      const account = await createConnectAccount(owner.email, 'merchant');
      merchant = await prisma.merchant.update({
        where: { id: merchant.id },
        data: { stripeAccountId: account.id }
      });
    }

    const accountLink = await createAccountLink(
      merchant.stripeAccountId!,
      // See the note in nonprofitController: Stripe returns here on exit,
      // not on completion, so this must not claim success.
      `${process.env.APP_URL}/merchant/dashboard?stripe=returned`,
      `${process.env.APP_URL}/merchant/dashboard?stripe=refresh`
    );

    res.json({ url: accountLink.url });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
};

export const getAvailability = async (req: AuthRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const merchant = await prisma.merchant.findUnique({ where: { userId: req.user.id } });
    if (!merchant) return res.status(404).json({ error: 'Merchant profile not found' });
    const windows = await prisma.merchantAvailability.findMany({
      where: { merchantId: merchant.id },
      orderBy: { dayOfWeek: 'asc' }
    });
    res.json(windows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
};

export const getCalendarFeed = async (req: AuthRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const merchant = await prisma.merchant.findUnique({
      where: { userId: req.user.id },
      include: { user: { select: { firstName: true, lastName: true } } }
    });
    if (!merchant) return res.status(404).json({ error: 'Merchant profile not found' });

    const bookings = await prisma.booking.findMany({
      where: { merchantId: merchant.id, status: { in: ['PENDING', 'CONFIRMED', 'COMPLETED'] } },
      include: {
        listing: { select: { name: true } },
        consumer: { select: { firstName: true, lastName: true } }
      },
      orderBy: { scheduledDate: 'asc' }
    });

    const stamp = (d: Date) => d.toISOString().replace(/[-:]/g, '').replace('.000', '');
    // Calendar text is comma, semicolon and line-break sensitive.
    const text = (t: string) => t.replace(/[\\;,]/g, '\\$&').replace(/\r?\n/g, ' ');

    const events = bookings.map(b => {
      const start = localInstant(storedDay(b.scheduledDate), b.scheduledTime);
      const dtStart = stamp(start);
      const dtEnd = stamp(new Date(start.getTime() + b.durationMinutes * 60_000));
      return [
        'BEGIN:VEVENT',
        `UID:${b.id}@goodcircles.com`,
        `DTSTART:${dtStart}`,
        `DTEND:${dtEnd}`,
        `DTSTAMP:${stamp(new Date(b.createdAt.setMilliseconds(0)))}`,
        `SUMMARY:${text(b.listing.name)}`,
        `DESCRIPTION:${text(`Customer: ${b.consumer.firstName ?? ''} ${b.consumer.lastName ?? ''}. Status: ${b.status}`)}`,
        `STATUS:${b.status === 'CONFIRMED' ? 'CONFIRMED' : b.status === 'COMPLETED' ? 'CONFIRMED' : 'TENTATIVE'}`,
        'END:VEVENT'
      ].join('\r\n');
    }).join('\r\n');

    const ical = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//Good Circles//Merchant Calendar//EN',
      'CALSCALE:GREGORIAN',
      'METHOD:PUBLISH',
      `X-WR-CALNAME:Good Circles - ${merchant.businessName}`,
      events,
      'END:VCALENDAR'
    ].join('\r\n');

    res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="goodcircles-schedule.ics"');
    res.send(ical);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
};

export const updateAvailability = async (req: AuthRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });

  try {
    const merchant = await prisma.merchant.findUnique({ where: { userId: req.user.id } });
    if (!merchant) return res.status(404).json({ error: 'Merchant profile not found' });

    const windows = z.array(z.object({
      dayOfWeek: z.number().min(0).max(6),
      startTime: z.string().regex(/^\d{2}:\d{2}$/),
      endTime: z.string().regex(/^\d{2}:\d{2}$/)
    })).parse(req.body);

    await AvailabilityService.setWeeklyAvailability(merchant.id, windows);
    res.json({ message: 'Availability updated' });
  } catch (err: any) {
    if (err instanceof z.ZodError) return res.status(400).json({ error: err.issues });
    res.status(500).json({ error: err.message });
  }
};

export const addBlock = async (req: AuthRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });

  try {
    const merchant = await prisma.merchant.findUnique({ where: { userId: req.user.id } });
    if (!merchant) return res.status(404).json({ error: 'Merchant profile not found' });

    const { startDate, endDate, reason } = z.object({
      startDate: z.string().datetime(),
      endDate: z.string().datetime(),
      reason: z.string().optional()
    }).parse(req.body);

    const block = await AvailabilityService.addBlock(merchant.id, new Date(startDate), new Date(endDate), reason);
    res.status(201).json(block);
  } catch (err: any) {
    if (err instanceof z.ZodError) return res.status(400).json({ error: err.issues });
    res.status(500).json({ error: err.message });
  }
};

export const getSchedule = async (req: AuthRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });

  try {
    const merchant = await prisma.merchant.findUnique({ where: { userId: req.user.id } });
    if (!merchant) return res.status(404).json({ error: 'Merchant profile not found' });

    const schedule = await BookingService.getMerchantSchedule(merchant.id);
    res.json(schedule);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
};

export const getDashboardMetrics = async (req: AuthRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });

  try {
    const merchant = await prisma.merchant.findUnique({ where: { userId: req.user.id } });
    if (!merchant) return res.status(404).json({ error: 'Merchant profile not found' });

    const transactions = await prisma.transaction.findMany({
      where: { status: 'COMPLETED', merchantId: merchant.id }
    });

    const totalSales = transactions.reduce((sum, t) => sum + Number(t.grossAmount), 0);
    const netRevenue = transactions.reduce((sum, t) => sum + Number(t.merchantNet), 0);
    const nonprofitContributions = transactions.reduce((sum, t) => sum + Number(t.nonprofitShare), 0);
    const platformFees = transactions.reduce((sum, t) => sum + Number(t.platformFee), 0);
    // Only count discounts actually given to customers (excludes waived/redirected discounts)
    const discountsGiven = transactions
      .filter(t => !t.discountWaived)
      .reduce((sum, t) => sum + Number(t.discountAmount), 0);

    // Mock processing fees saved (assuming 3% saved via platform)
    const processingFeesSaved = totalSales * 0.03;

    res.json({
      totalSales,
      netRevenue,
      nonprofitContributions,
      platformFees,
      discountsGiven,
      processingFeesSaved,
      transactionCount: transactions.length
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
};

export const getRevenueChartData = async (req: AuthRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });

  try {
    const merchant = await prisma.merchant.findUnique({ where: { userId: req.user.id } });
    if (!merchant) return res.status(404).json({ error: 'Merchant profile not found' });

    const thirtyDaysAgo = new Date();
    thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

    const transactions = await prisma.transaction.findMany({
      where: {
        status: 'COMPLETED',
        merchantId: merchant.id,
        createdAt: { gte: thirtyDaysAgo }
      },
      orderBy: { createdAt: 'asc' }
    });

    // Group by date
    const chartData = transactions.reduce((acc: any[], t) => {
      const date = t.createdAt.toISOString().split('T')[0];
      const existing = acc.find(d => d.date === date);
      if (existing) {
        existing.revenue += t.merchantNet;
      } else {
        acc.push({ date, revenue: t.merchantNet });
      }
      return acc;
    }, []);

    res.json(chartData);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
};

export const getFinancialReport = async (req: AuthRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });

  try {
    const { startDate, endDate } = req.query;
    const merchant = await prisma.merchant.findUnique({ where: { userId: req.user.id } });
    if (!merchant) return res.status(404).json({ error: 'Merchant profile not found' });

    const where: any = { merchantId: merchant.id };
    if (startDate || endDate) {
      where.createdAt = {};
      if (startDate) where.createdAt.gte = new Date(startDate as string);
      if (endDate) where.createdAt.lte = new Date(endDate as string);
    }

    const transactions = await prisma.transaction.findMany({
      where: { ...where, status: 'COMPLETED' },
      orderBy: { createdAt: 'desc' },
      include: {
        productService: { select: { name: true } },
        nonprofit: { select: { orgName: true } }
      }
    });

    res.json(toJson(transactions));
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
};

export const getTaxSummary = async (req: AuthRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const merchant = await prisma.merchant.findUnique({ where: { userId: req.user.id } });
    if (!merchant) return res.status(404).json({ error: 'Merchant profile not found' });
    const year = parseInt(req.query.year as string) || new Date().getFullYear();
    const { DonationReceiptService } = await import('../services/donationReceiptService');
    const summary = await DonationReceiptService.getMerchantTaxSummary(merchant.id, year);
    res.json(summary);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
};

export const getBookings = async (req: AuthRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });

  try {
    const merchant = await prisma.merchant.findUnique({ where: { userId: req.user.id } });
    if (!merchant) return res.status(404).json({ error: 'Merchant profile not found' });

    const bookings = await prisma.booking.findMany({
      where: { merchantId: merchant.id },
      include: {
        consumer: { select: { firstName: true, lastName: true, email: true } },
        listing: { select: { name: true } }
      },
      orderBy: { scheduledDate: 'asc' }
    });

    res.json(bookings);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
};

export const updateBookingStatus = async (req: AuthRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });
  const { id } = req.params;
  const { status } = z.object({ status: z.enum(['CONFIRMED', 'COMPLETED', 'CANCELLED']) }).parse(req.body);

  try {
    const merchant = await prisma.merchant.findUnique({ where: { userId: req.user.id } });
    if (!merchant) return res.status(404).json({ error: 'Merchant profile not found' });

    const booking = await prisma.booking.findFirst({
      where: { id: id as string, merchantId: merchant.id }
    });
    if (!booking) return res.status(404).json({ error: 'Booking not found' });

    // Through the booking service, never straight to the row: writing COMPLETED
    // here marked jobs paid that nobody had been asked to pay for.
    const updated =
      status === 'CONFIRMED' ? await BookingService.confirmBooking(booking.id, merchant.id)
      : status === 'COMPLETED' ? await BookingService.completeBooking(booking.id, merchant.id)
      : await BookingService.cancelBooking(booking.id, req.user.id, 'MERCHANT', 'Cancelled by the merchant');

    res.json(updated);
  } catch (err: any) {
    if (err?.statusCode) return res.status(err.statusCode).json({ error: err.message });
    res.status(500).json({ error: err.message });
  }
};

/**
 * Co-op deals, supply-chain matches and deal commitments.
 *
 * WHAT THESE REPLACED: all three handlers returned hardcoded data. getCoopDeals
 * invented suppliers ("Bulk Coffee Beans / Ethical Beans Co. / 15%"),
 * getSupplyChainMatches invented named businesses and figures ("Sysco ->
 * Local Harvest Collective, 12% savings, impact score 95"), and
 * commitToCoopDeal replied `status: 'SUCCESS'` while recording nothing -- a
 * merchant committing to purchase volume was told it worked and it had not.
 *
 * All three were shadowing implementations that already existed and worked:
 * CoopService.commitToDeal (which upserts the commitment and recomputes the
 * deal total from an aggregate) and SupplyChainService.getMatches.
 *
 * Note the units, which the mock data had wrong in kind, not just in value:
 * SupplyMatch.potentialSavings is a DOLLAR amount per month (computed as
 * avgMonthlySpend * 0.05), and matchConfidence is on a 0-1 scale. The mock
 * rendered them as "12%" and "95%".
 */
export const getCoopDeals = async (req: AuthRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const merchant = await prisma.merchant.findUnique({ where: { userId: req.user.id } });
    if (!merchant) return res.status(404).json({ error: 'Merchant profile not found' });

    // Only deals in purchasing groups this merchant actually belongs to.
    const deals = await prisma.groupDeal.findMany({
      where: {
        status: 'OPEN',
        group: { members: { some: { merchantId: merchant.id, isActive: true } } },
      },
      orderBy: { deadline: 'asc' },
    });

    res.json(deals.map(d => {
      const retail = Number(d.unitPriceRetail);
      const group = Number(d.unitPriceGroup);
      const pct = retail > 0 ? Math.round(((retail - group) / retail) * 100) : 0;
      return {
        id: d.id,
        name: d.productDescription,
        supplier: d.supplierName,
        discount: `${pct}%`,
        minQuantity: d.minQuantity,
        currentCommitted: d.currentCommitments,
        deadline: d.deadline,
      };
    }));
  } catch (err: any) {
    logger.error('getCoopDeals failed', { error: err.message });
    res.status(500).json({ error: err.message });
  }
};

export const commitToCoopDeal = async (req: AuthRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const { id } = req.params;
    const { quantity } = z.object({ quantity: z.number().int().positive() }).parse(req.body);

    const merchant = await prisma.merchant.findUnique({ where: { userId: req.user.id } });
    if (!merchant) return res.status(404).json({ error: 'Merchant profile not found' });

    const commitment = await CoopService.commitToDeal(id as string, merchant.id, quantity);
    res.json(commitment);
  } catch (err: any) {
    // A closed deal or a non-member is the caller's problem, not a server fault.
    const clientFault = /not open|does not exist|not an active member/i.test(err.message || '');
    logger.error('commitToCoopDeal failed', { error: err.message });
    res.status(clientFault ? 400 : 500).json({ error: err.message });
  }
};

export const getSupplyChainMatches = async (req: AuthRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const merchant = await prisma.merchant.findUnique({ where: { userId: req.user.id } });
    if (!merchant) return res.status(404).json({ error: 'Merchant profile not found' });

    const matches = await SupplyChainService.getMatches(merchant.id);

    // The supplier the merchant currently buys from, where they have told us.
    const relationships = await prisma.supplyRelationship.findMany({
      where: { buyerMerchantId: merchant.id },
    });
    const currentByCategory = new Map<string, string>();
    for (const rel of relationships) {
      const name = rel.externalSupplierName;
      if (name) currentByCategory.set(rel.productCategory, name);
    }

    res.json(matches.map((m: any) => ({
      id: m.id,
      productCategory: m.productCategory,
      currentSupplier: currentByCategory.get(m.productCategory) ?? null,
      suggestedMatch: m.suggestedSupplier?.businessName ?? null,
      // Dollars per month, not a percentage.
      potentialMonthlySavings: Number(m.potentialSavings),
      // 0-1 from the matching heuristic, surfaced as a percentage.
      matchConfidencePct: Math.round((m.matchConfidence ?? 0) * 100),
    })));
  } catch (err: any) {
    logger.error('getSupplyChainMatches failed', { error: err.message });
    res.status(500).json({ error: err.message });
  }
};

export const getBenefitsPrograms = async (req: AuthRequest, res: Response) => {
  /**
   * This was labelled "Mock benefits programs" and showed merchants a
   * "Community Health Plan — Full Medical/Dental — $450/mo per employee —
   * 25% vs market" and a "Co-op Retirement Fund — 401k with 5% Match". None of
   * it existed. Offering a business owner health coverage and a retirement plan
   * that are literals in a controller is the most consequential invented data
   * in this codebase: a merchant could believe their staff were covered.
   *
   * The BenefitProgram table exists. Read it. It is empty in production, which
   * is the truth — no benefits have been arranged yet.
   */
  try {
    const programs = await prisma.benefitProgram.findMany({
      where: { isActive: true },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true, type: true, providerName: true, groupRateMonthly: true,
        individualRateMonthly: true, minParticipants: true,
      },
    });
    res.json(programs.map(p => ({
      id: p.id,
      name: p.providerName,
      type: p.type,
      groupRateMonthly: Number(p.groupRateMonthly),
      individualRateMonthly: Number(p.individualRateMonthly),
      minParticipants: p.minParticipants,
    })));
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
};

const BENEFIT_CATEGORIES = ['health', 'dental', 'vision', 'liability', 'workers_comp', 'retirement'] as const;

/**
 * Indicative benefit demand.
 *
 * A carrier quoting a group rate asks one thing first: how many policies. Until
 * merchants say, any approach to an insurer is guesswork. This collects that,
 * and NOTHING ELSE — it is not an enrolment, creates no BenefitEnrollment, and
 * confers no coverage. The merchant-facing copy says so in those words, because
 * a form that asks how many staff you would cover is exactly the kind of thing
 * someone could mistake for signing up.
 */
export const getBenefitInterest = async (req: AuthRequest, res: Response) => {
  try {
    const merchant = await prisma.merchant.findUnique({ where: { userId: req.user!.id } });
    if (!merchant) return res.status(404).json({ error: 'Merchant not found' });

    const mine = await prisma.benefitInterest.findUnique({ where: { merchantId: merchant.id } });
    res.json(mine ? {
      policyCount: mine.policyCount,
      categories: mine.categories,
      updatedAt: mine.updatedAt,
    } : null);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
};

export const saveBenefitInterest = async (req: AuthRequest, res: Response) => {
  try {
    const { policyCount, categories } = z.object({
      policyCount: z.number().int().min(0).max(10000),
      categories: z.array(z.enum(BENEFIT_CATEGORIES)).max(BENEFIT_CATEGORIES.length),
    }).parse(req.body);

    const merchant = await prisma.merchant.findUnique({ where: { userId: req.user!.id } });
    if (!merchant) return res.status(404).json({ error: 'Merchant not found' });

    const saved = await prisma.benefitInterest.upsert({
      where: { merchantId: merchant.id },
      create: { merchantId: merchant.id, policyCount, categories },
      update: { policyCount, categories },
    });
    res.json({ policyCount: saved.policyCount, categories: saved.categories, updatedAt: saved.updatedAt });
  } catch (err: any) {
    if (err?.name === 'ZodError') return res.status(400).json({ error: 'Invalid response', detail: err.issues });
    res.status(500).json({ error: err.message });
  }
};

export const enrollInBenefit = async (req: AuthRequest, res: Response) => {
  /**
   * This replied { status: 'ENROLLED' } and wrote nothing. A merchant clicking
   * enrol on a health plan was told they were enrolled, with no record created
   * anywhere and no provider involved. Telling someone they have medical
   * coverage when they do not is not a bug to defer.
   *
   * Real enrolment needs decisions this code cannot make on its own — who the
   * carrier is, when coverage starts, who collects premiums, what happens to an
   * employee mid-term — so this refuses plainly instead of pretending.
   */
  z.object({ programId: z.string() }).parse(req.body);
  res.status(501).json({
    error: 'BENEFITS_NOT_AVAILABLE',
    message:
      'Benefits enrolment is not available yet. No enrolment has been recorded and ' +
      'you are not covered. Nothing was submitted to any provider.',
  });
};

// ── B2B Restocking Order ───────────────────────────────────────────────────────
// Merchant buys from another merchant's listing using their GCLA wallet.
// The buying merchant acts as "neighbor" in the transaction flow.

const b2bOrderSchema = z.object({
  productServiceId: z.string().uuid(),
  nonprofitId: z.string().uuid(),
  discountWaived: z.boolean().default(false),
});

export const placeB2BOrder = async (req: AuthRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });

  try {
    const { productServiceId, nonprofitId, discountWaived } = b2bOrderSchema.parse(req.body);

    const product = await prisma.productService.findUnique({
      where: { id: productServiceId },
      include: { merchant: true },
    });
    if (!product || !product.isActive) return res.status(404).json({ error: 'Product not available' });

    const result = await TransactionService.processTransaction({
      neighborId: req.user.id,
      merchantId: product.merchantId,
      productServiceId,
      nonprofitId,
      paymentMethod: 'INTERNAL',
      discountWaived,
    });

    res.status(201).json(result);
  } catch (err: any) {
    if (err instanceof z.ZodError) return res.status(400).json({ error: err.issues });
    res.status(500).json({ error: err.message });
  }
};

// ── QR Checkout (merchant scans consumer token) ────────────────────────────────


export const processQrCheckout = async (req: AuthRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });

  // In-person checkout is not available, and this refuses before the shopper's token
  // is spent.
  //
  // It settled from the neighbour's custodial balance until 22 December, when the
  // balance was removed as a money-transmitter trigger. Nothing replaced it, so the
  // handler went on passing paymentMethod 'INTERNAL' to processTransaction, where
  // normalizePaymentMethod refuses it with "Paying from a Good Circles balance is no
  // longer available. Please pay by card." A merchant scanning a customer at a market
  // stall was shown a message about a feature that no longer exists, for a payment
  // they were trying to take in person, and the scanner reported it as "Settlement
  // failed". The route is reachable: MerchantPortalView renders HandshakeScanner and
  // merchantService.processQrCheckout posts here.
  //
  // It also consumed the QR token first, and those are single-use -- so a failed
  // attempt burned the shopper's code and they had to generate another to try again.
  //
  // The implementation is in git history (the commit that added this comment) for
  // whoever builds the Stripe-settled version. Restoring it means settling through
  // Stripe Connect, not reinstating a balance.
  // Refuses whatever CASH_PAYMENTS_LOCKED says: opening that lock does not build
  // the settlement, so there is nothing for this route to do until someone does.
  return res.status(503).json({
    error: `${CASH_LOCKED_MESSAGE} For now, please take this sale by card in the app.`,
    code: 'CASH_LOCKED',
  });
};

// ── COGS Suggestions from supply chain matches ────────────────────────────────

export const getCogsSuggestions = async (req: AuthRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });

  try {
    const merchant = await prisma.merchant.findUnique({ where: { userId: req.user.id } });
    if (!merchant) return res.status(404).json({ error: 'Merchant profile not found' });

    const suggestions = await prisma.cogsSuggestion.findMany({
      where: { merchantId: merchant.id, status: 'PENDING' },
      include: {
        listing: { select: { name: true, category: true } },
        supplyMatch: { select: { productCategory: true, potentialSavings: true } },
      },
      orderBy: { createdAt: 'desc' },
    });

    res.json(toJson(suggestions));
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
};

export const respondToCogsSuggestion = async (req: AuthRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });
  const suggestionId = req.params.id as string;

  try {
    const { action } = z.object({ action: z.enum(['ACCEPTED', 'DISMISSED']) }).parse(req.body);
    const merchant = await prisma.merchant.findUnique({ where: { userId: req.user.id } });
    if (!merchant) return res.status(404).json({ error: 'Merchant profile not found' });

    const suggestion = await prisma.cogsSuggestion.findFirst({
      where: { id: suggestionId, merchantId: merchant.id },
    });
    if (!suggestion) return res.status(404).json({ error: 'Suggestion not found' });

    const updated = await prisma.cogsSuggestion.update({
      where: { id: suggestionId },
      data: { status: action },
    });

    // If accepted and linked to a specific listing, apply the new COGS
    if (action === 'ACCEPTED' && suggestion.listingId) {
      await prisma.productService.update({
        where: { id: suggestion.listingId },
        data: { cogs: suggestion.suggestedCogs },
      });
    }

    res.json(toJson(updated));
  } catch (err: any) {
    if (err instanceof z.ZodError) return res.status(400).json({ error: err.issues });
    res.status(500).json({ error: err.message });
  }
};

// Margin Copilot — deterministic margin analysis over the merchant's OWN products
// (+ optional Claude narrative). Scoped to the authenticated merchant only.
export const getMarginCopilot = async (req: AuthRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const merchant = await prisma.merchant.findUnique({ where: { userId: req.user.id } });
    if (!merchant) return res.status(404).json({ error: 'Merchant profile not found' });
    const result = await MarginCopilotService.analyze(merchant.id);
    res.json(result);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
};


/**
 * Whether this merchant can actually be paid.
 *
 * Merchants had `setupStripe` but no way to ask how onboarding had gone, so a
 * merchant who abandoned the Stripe form had no signal that their listings
 * could not be purchased. Mirrors the nonprofit endpoint and reports real
 * readiness rather than the mere existence of an account id, which is created
 * the moment onboarding STARTS.
 *
 * `currentlyDue` is this merchant's own outstanding requirements, so it is
 * theirs to see. Do not copy it onto any shopper-facing response.
 */
export const getStripeStatus = async (req: AuthRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });

  try {
    const merchant = await prisma.merchant.findUnique({ where: { userId: req.user.id } });
    if (!merchant) return res.status(404).json({ error: 'Merchant profile not found' });

    if (!merchant.stripeAccountId) {
      return res.json({
        isConnected: false,
        isReady: false,
        accountId: null,
        reason: 'Payment setup has not been started yet.',
        currentlyDue: [],
      });
    }

    let readiness;
    try {
      readiness = await getAccountReadiness(merchant.stripeAccountId);
    } catch (err: any) {
      // Report unknown rather than asserting either state, so this never
      // claims "all set" on a failed lookup.
      logger.error('[Merchant] Stripe readiness lookup failed', {
        requestId: (req as any).id,
        merchantId: merchant.id,
        detail: err?.message ?? String(err),
      });
      // A dead id and an unreachable Stripe are not the same problem. Telling
      // someone to "refresh shortly" when their stored account does not exist
      // leaves them refreshing forever, with no hint that reconnecting is the
      // fix. Ask which it is before answering.
      const failure = classifyAccountLookupError(err);
      if (failure === 'UNUSABLE') {
        return res.json({
          isConnected: false,
          isReady: false,
          accountId: merchant.stripeAccountId,
          canReconnect: true,
          reason:
            'Your payment account can no longer be reached by Good Circles. ' +
            'Reconnecting will set it up again \u2014 nothing else about your account changes.',
          currentlyDue: [],
        });
      }
      return res.json({
        isConnected: true,
        isReady: null,
        accountId: merchant.stripeAccountId,
        canReconnect: false,
        reason: 'Could not reach Stripe to check your payment setup. Please refresh shortly.',
        currentlyDue: [],
      });
    }

    res.json({
      isConnected: true,
      isReady: readiness.ready,
      accountId: merchant.stripeAccountId,
      detailsSubmitted: readiness.detailsSubmitted,
      payoutsEnabled: readiness.payoutsEnabled,
      transfersCapability: readiness.transfersCapability,
      reason: readiness.reason,
      currentlyDue: readiness.currentlyDue,
    });
  } catch (err: any) {
    res.status(err?.statusCode ?? 500).json({ error: err.message });
  }
};

/**
 * Clear a merchant's stored Stripe account id so they can connect again.
 *
 * Exists because a stale id is otherwise unrecoverable from the UI: onboarding
 * only runs when the column is empty, so a merchant holding an id that Stripe
 * will not accept is stuck with no way out. That took a database migration to
 * fix once already.
 *
 * Stripe is asked first, every time. Clearing an id that still points at a
 * working account would orphan the account and any balance sitting on it, so
 * the column is only emptied once Stripe itself says the id is unusable. A
 * lookup that merely fails to connect changes nothing.
 *
 * Clearing is all this does. The caller then starts ordinary onboarding, which
 * is already tested, rather than this duplicating account creation.
 */
export const reconnectStripe = async (req: AuthRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });

  try {
    const record = await prisma.merchant.findUnique({ where: { userId: req.user.id } });
    if (!record) return res.status(404).json({ error: 'Merchant profile not found' });

    if (!record.stripeAccountId) {
      // Already clear: nothing to undo, and onboarding is open to them.
      return res.json({ cleared: false, readyToConnect: true, reason: 'Payment setup has not been started yet.' });
    }

    const inspection = await inspectStoredAccount(record.stripeAccountId);

    if (inspection.usable) {
      return res.status(409).json({
        error:
          'This payment account is still active, so it has not been disconnected. ' +
          'Disconnecting a working account would strand any money held in it. ' +
          'If something looks wrong, contact support@goodcircles.org.',
        code: 'ACCOUNT_STILL_USABLE',
      });
    }

    if (inspection.failure === 'UNREACHABLE') {
      return res.status(503).json({
        error:
          'Stripe could not be reached just now, so nothing has been changed. ' +
          'Please try again in a few minutes.',
        code: 'STRIPE_UNREACHABLE',
      });
    }

    const previous = record.stripeAccountId;
    await prisma.merchant.update({
      where: { id: record.id },
      data: { stripeAccountId: null },
    });

    logger.warn('[Merchant] Stripe account id cleared for reconnect', {
      requestId: (req as any).id,
      merchantId: record.id,
      previousAccountId: previous,
      detail: inspection.detail,
    });

    res.json({
      cleared: true,
      readyToConnect: true,
      reason: 'Your previous payment account has been disconnected. You can now set it up again.',
    });
  } catch (err: any) {
    logger.error('[Merchant] Stripe reconnect failed', {
      requestId: (req as any).id,
      detail: err?.message ?? String(err),
    });
    res.status(err?.statusCode ?? 500).json({ error: err.message });
  }
};
