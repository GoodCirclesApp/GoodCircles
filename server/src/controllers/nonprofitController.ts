import { Request, Response } from 'express';
import { ReferralService } from '../services/referralService';
import { AuthRequest } from '../middleware/authMiddleware';
import { prisma } from '../lib/prisma';
import { z } from 'zod';
import { DonationReceiptService } from '../services/donationReceiptService';
import { getAccountReadiness, createConnectAccount, createAccountLink,
  classifyAccountLookupError,
  inspectStoredAccount,
} from '../services/stripeService';
import { logger } from '../utils/logger';
import { toJson } from '../lib/decimalJson';



/** A refund never takes back the nonprofit's share, so a refunded sale still counts for them. */
const KEPT = { in: ['COMPLETED', 'REFUNDED'] };

export const getReferralCode = async (req: AuthRequest, res: Response) => {
  if (!req.user || req.user.role !== 'NONPROFIT') {
    return res.status(403).json({ error: 'Only nonprofits can access referral codes' });
  }

  try {
    const nonprofit = await prisma.nonprofit.findUnique({
      where: { userId: req.user.id }
    });

    if (!nonprofit) {
      return res.status(404).json({ error: 'Nonprofit record not found' });
    }

    const code = await ReferralService.getReferralCode(nonprofit.id);
    res.json({ referralCode: code });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
};

export const getReferrals = async (req: AuthRequest, res: Response) => {
  if (!req.user || req.user.role !== 'NONPROFIT') {
    return res.status(403).json({ error: 'Only nonprofits can access referrals' });
  }

  try {
    const nonprofit = await prisma.nonprofit.findUnique({
      where: { userId: req.user.id }
    });

    if (!nonprofit) {
      return res.status(404).json({ error: 'Nonprofit record not found' });
    }

    const referrals = await ReferralService.getNonprofitReferrals(nonprofit.id);
    res.json(referrals);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
};

export const getReferralDetail = async (req: AuthRequest, res: Response) => {
  if (!req.user || req.user.role !== 'NONPROFIT') {
    return res.status(403).json({ error: 'Only nonprofits can access referral details' });
  }

  try {
    const nonprofit = await prisma.nonprofit.findUnique({
      where: { userId: req.user.id }
    });

    if (!nonprofit) {
      return res.status(404).json({ error: 'Nonprofit record not found' });
    }

    const detail = await ReferralService.getReferralDetail(req.params.id as string, nonprofit.id);
    res.json(detail);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
};

export const getStats = async (req: AuthRequest, res: Response) => {
  if (!req.user || req.user.role !== 'NONPROFIT') {
    return res.status(403).json({ error: 'Unauthorized' });
  }

  try {
    const nonprofit = await prisma.nonprofit.findUnique({
      where: { userId: req.user.id }
    });

    if (!nonprofit) return res.status(404).json({ error: 'Nonprofit not found' });

    const transactions = await prisma.transaction.findMany({
      where: { status: KEPT, nonprofitId: nonprofit.id }
    });

    const totalFunding = transactions.reduce((sum, tx) => sum + Number(tx.nonprofitShare), 0);
    const thisMonth = new Date();
    thisMonth.setDate(1);
    const monthlyFunding = transactions
      .filter(tx => new Date(tx.createdAt) >= thisMonth)
      .reduce((sum, tx) => sum + Number(tx.nonprofitShare), 0);

    const uniqueSupporters = new Set(transactions.map(tx => tx.neighborId)).size;
    const uniqueMerchants = new Set(transactions.map(tx => tx.merchantId)).size;

    // Real 6-month trend from transaction data
    const monthNames = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
    const now = new Date();
    const trend: { month: string; amount: number }[] = [];
    for (let i = 5; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const start = new Date(d.getFullYear(), d.getMonth(), 1);
      const end = new Date(d.getFullYear(), d.getMonth() + 1, 1);
      const agg = await prisma.transaction.aggregate({
        where: { status: KEPT, nonprofitId: nonprofit.id, createdAt: { gte: start, lt: end } },
        _sum: { nonprofitShare: true },
      });
      trend.push({ month: monthNames[d.getMonth()], amount: Number(agg._sum.nonprofitShare ?? 0) });
    }

    res.json({
      totalFunding,
      monthlyFunding,
      transactionCount: transactions.length,
      uniqueSupporters,
      uniqueMerchants,
      trend
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
};

export const getTransactions = async (req: AuthRequest, res: Response) => {
  if (!req.user || req.user.role !== 'NONPROFIT') {
    return res.status(403).json({ error: 'Unauthorized' });
  }

  try {
    const nonprofit = await prisma.nonprofit.findUnique({
      where: { userId: req.user.id }
    });

    if (!nonprofit) return res.status(404).json({ error: 'Nonprofit not found' });

    const transactions = await prisma.transaction.findMany({
      where: { status: KEPT, nonprofitId: nonprofit.id },
      include: {
        merchant: true,
        productService: true
      },
      orderBy: { createdAt: 'desc' },
      take: 50
    });

    res.json(transactions.map(tx => ({
      id: tx.id,
      merchantName: tx.merchant.businessName,
      amount: Number(tx.nonprofitShare),
      category: tx.productService.category,
      date: tx.createdAt,
      status: 'SETTLED'
    })));
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
};

export const getAnalytics = async (req: AuthRequest, res: Response) => {
  if (!req.user || req.user.role !== 'NONPROFIT') {
    return res.status(403).json({ error: 'Unauthorized' });
  }

  try {
    const nonprofit = await prisma.nonprofit.findUnique({
      where: { userId: req.user.id }
    });

    if (!nonprofit) return res.status(404).json({ error: 'Nonprofit not found' });

    const transactions = await prisma.transaction.findMany({
      where: { status: KEPT, nonprofitId: nonprofit.id },
      include: { productService: true }
    });

    const categories: Record<string, number> = {};
    transactions.forEach(tx => {
      const cat = tx.productService.category;
      categories[cat] = (categories[cat] || 0) + Number(tx.nonprofitShare);
    });

    const topCategories = Object.entries(categories)
      .map(([name, value]) => ({ name, value }))
      .sort((a, b) => b.value - a.value);

    const geographicCoverage = new Set(
      transactions.map(tx => tx.consumerState).filter(Boolean)
    ).size;

    const totalShare = transactions.reduce((sum, tx) => sum + Number(tx.nonprofitShare), 0);

    res.json({
      topCategories,
      geographicCoverage,
      avgContribution: transactions.length > 0 ? totalShare / transactions.length : 0,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
};

export const getReferralInfo = async (req: AuthRequest, res: Response) => {
  if (!req.user || req.user.role !== 'NONPROFIT') {
    return res.status(403).json({ error: 'Unauthorized' });
  }

  try {
    const nonprofit = await prisma.nonprofit.findUnique({
      where: { userId: req.user.id },
      include: {
        referrals: {
          include: {
            merchant: true,
            payouts: { include: { tier: true } },
          },
        },
      },
    });

    if (!nonprofit) return res.status(404).json({ error: 'Nonprofit not found' });

    const totalEarnings = nonprofit.referrals.reduce(
      (sum, r) => sum + r.payouts.reduce((s, p) => s + Number(p.amount), 0),
      0
    );

    /**
     * This used to be `referralCode || nonprofit.id`, and the code is minted
     * lazily -- so for a nonprofit that had never opened the referrals screen
     * (every nonprofit, until "Refer a Merchant" got a menu entry) this handed
     * out a link containing the raw database id. A merchant entering that at
     * signup matches no nonprofit, and the referral was then dropped in
     * silence: the nonprofit recruited a merchant and was credited nothing.
     * Minting it here means the link always carries a code that resolves.
     *
     * The host also moved. The link pointed at goodcircles.org/join -- the
     * marketing site, which is deployed separately and does not read ?ref= --
     * so the code never reached the signup form. APP_URL is where the app that
     * reads ?ref= actually runs, and is the same variable the verification
     * emails already use.
     */
    const referralCode = await ReferralService.getReferralCode(nonprofit.id);
    const appUrl = (process.env.APP_URL ?? 'https://app.goodcircles.org').replace(/\/+$/, '');

    res.json({
      referralLink: `${appUrl}/?ref=${encodeURIComponent(referralCode)}`,
      referralCode,
      totalReferrals: nonprofit.referrals.length,
      totalEarnings,
      referredMerchants: nonprofit.referrals.map(r => ({
        id: r.id,
        name: r.merchant.businessName,
        status: r.is_active ? 'ACTIVE' : 'PENDING',
        earnings: r.payouts.reduce((s, p) => s + Number(p.amount), 0),
        currentTier: r.payouts.length > 0 ? r.payouts[r.payouts.length - 1].tier?.tierName ?? 'Active' : 'None',
      })),
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
};

export const getInitiatives = async (req: AuthRequest, res: Response) => {
  if (!req.user || req.user.role !== 'NONPROFIT') {
    return res.status(403).json({ error: 'Unauthorized' });
  }

  try {
    const nonprofit = await prisma.nonprofit.findUnique({
      where: { userId: req.user.id }
    });

    if (!nonprofit) return res.status(404).json({ error: 'Nonprofit not found' });

    const initiatives = await prisma.communityInitiative.findMany({
      where: { nonprofitId: nonprofit.id }
    });

    const supporterCounts = await Promise.all(
      initiatives.map(i =>
        prisma.transaction.count({ where: { status: 'COMPLETED', waivedToInitiativeId: i.id } })
      )
    );

    res.json(initiatives.map((i, idx) => ({
      id: i.id,
      title: i.title,
      description: i.description,
      goal: Number(i.fundingGoal),
      current: Number(i.currentFunding),
      supporters: supporterCounts[idx],
      status: i.isActive ? 'ACTIVE' : 'COMPLETED',
    })));
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
};

export const createInitiative = async (req: AuthRequest, res: Response) => {
  if (!req.user || req.user.role !== 'NONPROFIT') {
    return res.status(403).json({ error: 'Unauthorized' });
  }

  try {
    const nonprofit = await prisma.nonprofit.findUnique({
      where: { userId: req.user.id }
    });

    if (!nonprofit) return res.status(404).json({ error: 'Nonprofit not found' });

    const { title, description, goal } = req.body;

    const initiative = await prisma.communityInitiative.create({
      data: {
        title,
        description,
        fundingGoal: goal,
        createdBy: req.user.id,
        nonprofitId: nonprofit.id
      }
    });

    res.json(toJson(initiative));
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
};

export const updateProfile = async (req: AuthRequest, res: Response) => {
  if (!req.user || req.user.role !== 'NONPROFIT') {
    return res.status(403).json({ error: 'Unauthorized' });
  }

  try {
    const { orgName, missionStatement } = req.body;

    const nonprofit = await prisma.nonprofit.update({
      where: { userId: req.user.id },
      data: {
        orgName,
        missionStatement
      }
    });

    res.json(nonprofit);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
};

export const getPayouts = async (req: AuthRequest, res: Response) => {
  if (!req.user || req.user.role !== 'NONPROFIT') {
    return res.status(403).json({ error: 'Unauthorized' });
  }

  try {
    // No payout history yet: there is no Payout model and Stripe Connect disbursement
    // is not wired (money-out is gated). Return an honest empty list, never fabricated payouts.
    res.json([]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
};

// ── Donation Receipts ─────────────────────────────────────────────────────────

export const getAnnualReceipts = async (req: AuthRequest, res: Response) => {
  if (!req.user || req.user.role !== 'NONPROFIT') return res.status(403).json({ error: 'Unauthorized' });
  const year = parseInt(req.query.year as string) || new Date().getFullYear();
  try {
    const nonprofit = await prisma.nonprofit.findUnique({ where: { userId: req.user.id } });
    if (!nonprofit) return res.status(404).json({ error: 'Nonprofit not found' });
    const receipts = await DonationReceiptService.getNonprofitAnnualReceipts(nonprofit.id, year);
    res.json(receipts);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
};

// ── Nonprofit-as-Vendor ───────────────────────────────────────────────────────
// Allows a verified nonprofit to register as a vendor (creates a shadow Merchant
// record) so they can list services (tutoring, counseling, job training, etc.)
// through the standard marketplace. All proceeds flow to the nonprofit wallet.

export const registerAsVendor = async (req: AuthRequest, res: Response) => {
  if (!req.user || req.user.role !== 'NONPROFIT') return res.status(403).json({ error: 'Unauthorized' });
  try {
    const nonprofit = await prisma.nonprofit.findUnique({ where: { userId: req.user.id } });
    if (!nonprofit) return res.status(404).json({ error: 'Nonprofit not found' });
    if (!nonprofit.isVerified) return res.status(403).json({ error: 'Nonprofit must be verified before listing services' });

    const existing = await prisma.merchant.findUnique({ where: { userId: req.user.id } });
    if (existing) return res.json({ message: 'Already registered as vendor', merchant: existing });

    const merchant = await prisma.merchant.create({
      data: {
        userId: req.user.id,
        businessName: nonprofit.orgName,
        businessType: 'NONPROFIT_VENDOR',
        isVerified: true,
        onboardedAt: new Date(),
      },
    });

    res.status(201).json({ merchant });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
};

const nonprofitListingSchema = z.object({
  name: z.string().min(3),
  description: z.string().optional(),
  price: z.number().positive(),
  type: z.enum(['SERVICE']),
  category: z.string(),
  isActive: z.boolean().optional().default(true),
});

export const createNonprofitListing = async (req: AuthRequest, res: Response) => {
  if (!req.user || req.user.role !== 'NONPROFIT') return res.status(403).json({ error: 'Unauthorized' });
  try {
    const data = nonprofitListingSchema.parse(req.body);
    const merchant = await prisma.merchant.findUnique({ where: { userId: req.user.id } });
    if (!merchant) return res.status(403).json({ error: 'Register as a vendor first via POST /nonprofit/vendor/register' });

    const listing = await prisma.productService.create({
      data: { ...data, merchantId: merchant.id, cogs: 0 },
    });
    res.status(201).json(listing);
  } catch (err: any) {
    if (err instanceof z.ZodError) return res.status(400).json({ error: err.issues });
    res.status(500).json({ error: err.message });
  }
};

export const getNonprofitListings = async (req: AuthRequest, res: Response) => {
  if (!req.user || req.user.role !== 'NONPROFIT') return res.status(403).json({ error: 'Unauthorized' });
  try {
    const merchant = await prisma.merchant.findUnique({ where: { userId: req.user.id } });
    if (!merchant) return res.json([]);
    const listings = await prisma.productService.findMany({ where: { merchantId: merchant.id } });
    res.json(toJson(listings));
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
};

export const getStripeStatus = async (req: AuthRequest, res: Response) => {
  if (!req.user || req.user.role !== 'NONPROFIT') {
    return res.status(403).json({ error: 'Unauthorized' });
  }

  try {
    const nonprofit = await prisma.nonprofit.findUnique({
      where: { userId: req.user.id }
    });

    // `isConnected` used to be a bare null-check on the account id. An id is
    // minted the instant onboarding STARTS, so a nonprofit that opened the
    // Stripe form and walked away saw "connected" while every checkout naming
    // them was being refused -- with nothing on this page to explain why. Ask
    // Stripe for the real state and say what is still outstanding.
    //
    // This is the nonprofit's own account, so `currentlyDue` is theirs to see.
    // Do not copy this field onto any shopper-facing or cross-tenant response.
    if (!nonprofit?.stripeAccountId) {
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
      readiness = await getAccountReadiness(nonprofit.stripeAccountId);
    } catch (err: any) {
      // Stripe unreachable: report it as unknown rather than asserting either
      // state, so this page never claims "all set" on a failed lookup.
      logger.error('[Nonprofit] Stripe readiness lookup failed', {
        requestId: (req as any).id,
        nonprofitId: nonprofit.id,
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
          accountId: nonprofit.stripeAccountId,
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
        accountId: nonprofit.stripeAccountId,
        canReconnect: false,
        reason: 'Could not reach Stripe to check your payment setup. Please refresh shortly.',
        currentlyDue: [],
      });
    }

    res.json({
      isConnected: true,
      isReady: readiness.ready,
      accountId: nonprofit.stripeAccountId,
      detailsSubmitted: readiness.detailsSubmitted,
      payoutsEnabled: readiness.payoutsEnabled,
      transfersCapability: readiness.transfersCapability,
      reason: readiness.reason,
      currentlyDue: readiness.currentlyDue,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
};


/**
 * Start (or resume) Stripe Connect onboarding for a nonprofit.
 *
 * This did not exist. Nonprofits had `GET /stripe-status`, which reports
 * whether an account is ready, but nothing that could ever CREATE one --
 * while merchants had `setupStripe`. Since both `paymentController.createCheckout`
 * and `transactionService` refuse a sale without `nonprofit.stripeAccountId`,
 * and the readiness gate additionally requires that account to be payable, a
 * nonprofit could never become payable and therefore no checkout could ever
 * complete. A missing endpoint, not a missing credential.
 *
 * Idempotent: an account is created only once and the id is persisted
 * immediately. Re-calling returns a fresh onboarding link for the SAME
 * account, which is what a nonprofit needs when they abandon the Stripe form
 * and come back, or when Stripe asks for more documents later.
 */
export const setupStripe = async (req: AuthRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });
  if (req.user.role !== 'NONPROFIT') {
    return res.status(403).json({ error: 'Only a nonprofit account can set up nonprofit payouts.' });
  }

  try {
    let nonprofit = await prisma.nonprofit.findUnique({ where: { userId: req.user.id } });
    if (!nonprofit) {
      return res.status(404).json({ error: 'Nonprofit profile not found.' });
    }

    if (!nonprofit.stripeAccountId) {
      // Created with type 'nonprofit' so the account's metadata distinguishes
      // it from a merchant in the Stripe dashboard and in reconciliation.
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
      const account = await createConnectAccount(owner.email, 'nonprofit');
      // Persisted before the link is generated: if link creation fails we must
      // not orphan a Stripe account and create a second one on the next call.
      nonprofit = await prisma.nonprofit.update({
        where: { id: nonprofit.id },
        data: { stripeAccountId: account.id },
      });
      logger.info('[Nonprofit] created Stripe Connect account', {
        requestId: (req as any).id,
        nonprofitId: nonprofit.id,
        stripeAccountId: account.id,
      });
    }

    const base = process.env.APP_URL ?? '';
    const accountLink = await createAccountLink(
      nonprofit.stripeAccountId!,
      // NOT ?stripe=success: Stripe returns the member here when they leave
      // the flow, finished or not, so this said "success" even when setup was
      // incomplete. The dashboard re-checks the real account status on mount.
      `${base}/nonprofit/dashboard?stripe=returned`,
      `${base}/nonprofit/dashboard?stripe=refresh`
    );

    res.json({ url: accountLink.url, accountId: nonprofit.stripeAccountId });
  } catch (err: any) {
    logger.error('[Nonprofit] Stripe onboarding failed', {
      requestId: (req as any).id,
      userId: req.user?.id,
      detail: err?.stack ?? String(err?.message ?? err),
    });
    res.status(err?.statusCode ?? 500).json({ error: err.message });
  }
};

/**
 * Clear a nonprofit's stored Stripe account id so they can connect again.
 *
 * Exists because a stale id is otherwise unrecoverable from the UI: onboarding
 * only runs when the column is empty, so a nonprofit holding an id that Stripe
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
    const record = await prisma.nonprofit.findUnique({ where: { userId: req.user.id } });
    if (!record) return res.status(404).json({ error: 'Nonprofit profile not found' });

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
    await prisma.nonprofit.update({
      where: { id: record.id },
      data: { stripeAccountId: null },
    });

    logger.warn('[Nonprofit] Stripe account id cleared for reconnect', {
      requestId: (req as any).id,
      nonprofitId: record.id,
      previousAccountId: previous,
      detail: inspection.detail,
    });

    res.json({
      cleared: true,
      readyToConnect: true,
      reason: 'Your previous payment account has been disconnected. You can now set it up again.',
    });
  } catch (err: any) {
    logger.error('[Nonprofit] Stripe reconnect failed', {
      requestId: (req as any).id,
      detail: err?.message ?? String(err),
    });
    res.status(err?.statusCode ?? 500).json({ error: err.message });
  }
};
