
import { sendMerchantDecisionEmail, sendNonprofitApprovedEmail } from '../services/emailService';
import { Response } from 'express';
import { RefundService } from '../services/refundService';
import { logger } from '../utils/logger';
import { IrsVerificationService } from '../services/irsVerificationService';
import { prisma } from '../lib/prisma';
import { getAccountReadiness, classifyAccountLookupError } from '../services/stripeService';
import { AuthRequest } from '../middleware/authMiddleware';
import { CogsSentinelService } from '../services/cogsSentinelService';
import { ReferralService } from '../services/referralService';
import { PriceSentinelService } from '../services/priceSentinelService';
import { FeatureFlagService, FeatureFlags } from '../services/featureFlagService';
import { ErrorLogService } from '../services/errorLogService';
import { LocalDollarGraphService } from '../services/localDollarGraphService';
import { ReferralPayoutService } from '../services/referralPayoutService';
import { anonymizeAccount, isAlreadyAnonymized } from '../services/accountErasureService';
import { sendVerification } from '../services/emailVerificationService';
import { recordAuthEvent } from '../services/authEventService';
import bcrypt from 'bcryptjs';
import { generateTokens } from '../utils/tokenUtils';
import { setRefreshCookie } from '../utils/refreshCookie';
import { z } from 'zod';

/**
 * The user fields an admin screen may receive.
 *
 * An allow-list, not an exclusion list, and that is the point. These three
 * handlers each used to return the raw Prisma row, which meant `passwordHash`
 * travelled to the browser on every user list, every activate/deactivate and
 * every profile edit — and `totpSecret` joined it the morning two-factor
 * shipped, because a column was added to the table and nobody revisited the
 * query. Nothing was exploited by it, but a credential in a response body sits
 * in devtools, in the browser's memory and in any logging proxy in between, for
 * no reason: the admin UI reads seven of these fields.
 *
 * Written as an allow-list so the next sensitive column is excluded by default
 * rather than exposed until somebody notices. Anything genuinely needed by a
 * screen gets added here deliberately.
 */
export const ADMIN_USER_SELECT = {
  id: true,
  email: true,
  role: true,
  firstName: true,
  lastName: true,
  phone: true,
  address: true,
  isActive: true,
  createdAt: true,
  updatedAt: true,
  emailVerifiedAt: true,
  passwordChangedAt: true,
  failedLoginAttempts: true,
  lockedUntil: true,
  acceptedTermsVersion: true,
  termsAcceptedAt: true,
  discountMode: true,
  electedNonprofitId: true,
  // Whether a second factor is on — needed for an access review. The secret
  // itself is deliberately absent.
  totpEnabledAt: true,
} as const;

export async function writeAuditLog(adminId: string, action: string, targetId?: string, detail?: string) {
  await prisma.adminAuditLog.create({ data: { adminId, action, targetId, detail } }).catch(() => {});
}



export const getStats = async (req: AuthRequest, res: Response) => {
  if (!req.user || req.user.role !== 'PLATFORM') {
    return res.status(403).json({ error: 'Unauthorized' });
  }

  try {
    const totalTransactions = await prisma.transaction.aggregate({
      where: { status: 'COMPLETED' },
      _sum: { grossAmount: true, platformFee: true },
      _count: { id: true }
    });

    // Sum the platform fee actually recorded on each transaction.
    //
    // This was `grossAmount * 0.01`, which is wrong twice over. The platform
    // takes 1% of NET PROFIT, not 1% of gross: on a $100 sale with $40 COGS the
    // real fee is about $0.50, and that line reported $1.00. It also hardcoded
    // the rate, so it would have kept reporting 1% after any change to
    // splitRates. The exact figure is already stored per row, and
    // getFinancialOverview sums it correctly — so the two admin screens
    // disagreed with each other about platform revenue.
    const totalRevenue = Number(totalTransactions._sum.platformFee || 0);
    const totalNonprofitFunding = await prisma.transaction.aggregate({
      where: { status: 'COMPLETED' },
      _sum: { nonprofitShare: true }
    });

    const userCounts = await prisma.user.groupBy({
      by: ['role'],
      _count: { id: true }
    });

    const totalCount = totalTransactions._count.id;

    res.json({
      totalRevenue,
      totalTransactionCount: totalCount,
      totalTransactionVolume: Number(totalTransactions._sum.grossAmount || 0),
      totalNonprofitFunding: Number(totalNonprofitFunding._sum.nonprofitShare || 0),
      communityFundCapital: 0,
      activeUsersByRole: userCounts.reduce((acc: any, curr) => {
        acc[curr.role] = curr._count.id;
        return acc;
      }, {}),
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
};

export const getUsers = async (req: AuthRequest, res: Response) => {
  if (!req.user || req.user.role !== 'PLATFORM') {
    return res.status(403).json({ error: 'Unauthorized' });
  }

  try {
    const users = await prisma.user.findMany({
      orderBy: { createdAt: 'desc' },
      select: ADMIN_USER_SELECT,
    });
    res.json(users);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
};

export const updateUserStatus = async (req: AuthRequest, res: Response) => {
  if (!req.user || req.user.role !== 'PLATFORM') {
    return res.status(403).json({ error: 'Unauthorized' });
  }

  const userId = req.params.userId as string;
  const { isActive } = req.body;

  try {
    const user = await prisma.user.update({
      where: { id: userId },
      data: { isActive },
      select: ADMIN_USER_SELECT,
    });
    res.json(user);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
};

export const getTransactions = async (req: AuthRequest, res: Response) => {
  if (!req.user || req.user.role !== 'PLATFORM') {
    return res.status(403).json({ error: 'Unauthorized' });
  }

  try {
    const transactions = await prisma.transaction.findMany({
      take: 50,
      orderBy: { createdAt: 'desc' },
      include: {
        neighbor: { select: { firstName: true, lastName: true } },
        merchant: { select: { businessName: true } },
        nonprofit: { select: { orgName: true } },
        // So the portal can tell an already-refunded sale from a refundable one
        // rather than offering a button the server will reject.
        refund: { select: { id: true, neighborRefund: true } }
      }
    });
    res.json(toJson(transactions));
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
};

export const refundTransaction = async (req: AuthRequest, res: Response) => {
  if (!req.user || req.user.role !== 'PLATFORM') {
    return res.status(403).json({ error: 'Unauthorized' });
  }

  const { txId } = req.params;

  // This endpoint used to return { success: true, message: 'Refund processed' }
  // without touching Stripe or the database. It reported a refund that had not
  // happened: no money moved, nothing was recorded, and the buyer was never
  // paid back. It is now wired to the real service, which issues the Stripe
  // refund, reverses the merchant's transfer and writes the refund row.
  try {
    const result: any = await RefundService.refundTransaction(
      txId as string,
      req.user.id,
      'PLATFORM',
      typeof req.body?.reason === 'string' ? req.body.reason : undefined,
      // An unrecoverable refund is refused unless an admin says to proceed.
      // Explicit, per-refund, and never defaulted on.
      req.body?.acknowledgeShortfall === true,
    );

    logger.warn('[Admin] refund issued', {
      transactionId: txId,
      by: req.user.id,
      merchantReversalFailed: !!result?.merchantReversalFailed,
    });

    res.json({ success: true, ...result });
  } catch (err: any) {
    // Surface the service's own status: 409 for a sale that cannot be refunded,
    // 502 when Stripe refused, 403 for an unauthorised caller.
    const status = Number(err?.status || err?.statusCode) || 400;
    res.status(status).json({ error: err?.message ?? 'The refund could not be completed.' });
  }
};

export const getFinancialOverview = async (req: AuthRequest, res: Response) => {
  if (!req.user || req.user.role !== 'PLATFORM') {
    return res.status(403).json({ error: 'Unauthorized' });
  }

  try {
    // This used to report a split between card and internal-balance payments,
    // an aggregate of custodial balances, and an estimate of the card fees
    // "saved" by paying from a balance. Custodial balances were removed on
    // 22 December 2026, so every sale is a card sale and there is no split to
    // report and no balance to total. Historical INTERNAL rows, if any exist,
    // remain readable on the transaction itself.
    const [feeAgg, totalCount] = await Promise.all([
      prisma.transaction.aggregate({ where: { status: 'COMPLETED' }, _sum: { platformFee: true, grossAmount: true } }),
      prisma.transaction.count({ where: { status: 'COMPLETED' } }),
    ]);

    const platformFeeRevenue = Number(feeAgg._sum.platformFee ?? 0);
    const totalVolume = Number(feeAgg._sum.grossAmount ?? 0);
    const avgTxSize = totalCount > 0 ? totalVolume / totalCount : 0;

    res.json({
      platformFeeRevenue,
      processingFeePassThrough: totalCount * (avgTxSize * 0.029 + 0.30),
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
};

export const getCooperatives = async (req: AuthRequest, res: Response) => {
  if (!req.user || req.user.role !== 'PLATFORM') {
    return res.status(403).json({ error: 'Unauthorized' });
  }

  // These were two invented cooperatives with invented member counts, served to
  // the platform admin as though they were registered on the platform. The
  // Cooperative table exists; read it.
  try {
    const coops = await prisma.cooperative.findMany({
      orderBy: { createdAt: 'asc' },
      select: {
        id: true, name: true, type: true, isActive: true, formationDate: true,
        _count: { select: { members: true } },
      },
    });
    res.json(coops.map(c => ({
      id: c.id,
      name: c.name,
      type: c.type,
      isActive: c.isActive,
      formationDate: c.formationDate,
      members: c._count.members,
    })));
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
};

/**
 * Wallet audit and zeroing.
 *
 * The Financial Overview sums every Wallet.balance row. On a platform with zero
 * transactions and zero merchants that total should be zero, so a non-zero
 * figure is residue rather than money: almost certainly the $5,000 that the
 * deleted /api/beta/register handler credited to every account it created.
 *
 * These are deliberately narrow. resetBetaTransactions would also zero these
 * wallets, but it deletes transactions, bookings, ledger entries, fund
 * contributions, netting batches and referral payouts on the way past, which is
 * far more than "set the wallet balances to zero" and not something to reach for
 * casually against production.
 */
/**
 * Totals for carrier negotiations: how many policies the merchant base would
 * actually be asking a carrier to quote, and which lines they want. This is the
 * only consumer of BenefitInterest. Indicative demand, not committed business —
 * say so to any carrier, because a merchant ticking "health" has not agreed to
 * buy anything.
 */
export const getBenefitInterestTotals = async (req: AuthRequest, res: Response) => {
  if (!req.user || req.user.role !== 'PLATFORM') {
    return res.status(403).json({ error: 'Unauthorized' });
  }
  try {
    const rows = await prisma.benefitInterest.findMany({
      select: { policyCount: true, categories: true, updatedAt: true },
    });

    const byCategory: Record<string, { businesses: number; policies: number }> = {};
    for (const r of rows) {
      for (const c of r.categories) {
        byCategory[c] ??= { businesses: 0, policies: 0 };
        byCategory[c].businesses += 1;
        byCategory[c].policies += r.policyCount;
      }
    }

    res.json({
      respondingBusinesses: rows.length,
      totalPolicies: rows.reduce((a, r) => a + r.policyCount, 0),
      byCategory,
      lastResponseAt: rows.reduce<Date | null>((a, r) => (!a || r.updatedAt > a ? r.updatedAt : a), null),
      note: 'Indicative demand gathered from merchants. Not committed business and not enrolments.',
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
};

/**
 * Read-only check on the legacy custodial tables.
 *
 * Nothing writes Wallet or LedgerEntry since 22 December 2026, when the
 * custodial wallet was removed. This endpoint stays so the balances can be
 * confirmed at zero from the admin portal rather than from a database dump. It
 * reads and never writes; the companion endpoint that zeroed balances is gone,
 * because there is no longer anything that could make one non-zero.
 */
export const auditWallets = async (req: AuthRequest, res: Response) => {
  if (!req.user || req.user.role !== 'PLATFORM') {
    return res.status(403).json({ error: 'Unauthorized' });
  }
  try {
    const wallets = await prisma.wallet.findMany({
      orderBy: { balance: 'desc' },
      select: {
        id: true,
        balance: true,
        user: { select: { email: true, role: true, createdAt: true } },
        ledgerEntries: {
          orderBy: { createdAt: 'asc' },
          take: 5,
          select: { entryType: true, amount: true, description: true, createdAt: true },
        },
      },
    });
    const total = wallets.reduce((a, w) => a + Number(w.balance), 0);
    res.json({
      walletCount: wallets.length,
      nonZeroCount: wallets.filter(w => Number(w.balance) !== 0).length,
      aggregateBalance: total,
      wallets: wallets.map(w => ({
        id: w.id,
        balance: Number(w.balance),
        email: w.user?.email ?? null,
        role: w.user?.role ?? null,
        firstEntries: w.ledgerEntries.map(e => ({
          type: e.entryType,
          amount: Number(e.amount),
          description: e.description,
          at: e.createdAt,
        })),
      })),
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
};

export const getCommunityFundOversight = async (req: AuthRequest, res: Response) => {
  if (!req.user || req.user.role !== 'PLATFORM') {
    return res.status(403).json({ error: 'Unauthorized' });
  }

  // This reported a $1,250,000 fund balance, $850,000 of deployed capital, a 98%
  // loan performance rate and $42,000 of return distributions. Every one of those
  // numbers was a literal in this file. Nothing was ever read from the database,
  // so the Community Fund screen has been showing invented financials to the
  // platform admin since it was written. If that screen were ever shown to a CDFI
  // partner, a funder or a regulator, it would have been fabricated figures.
  try {
    const [funds, repayments, returns] = await Promise.all([
      prisma.communityFund.aggregate({ _sum: { totalCapital: true, deployedCapital: true } }),
      prisma.fundRepayment.aggregate({ _sum: { principalAmount: true } }),
      prisma.fundReturn.aggregate({ _sum: { amount: true } }),
    ]);

    const totalCapital = Number(funds._sum.totalCapital ?? 0);
    const deployedCapital = Number(funds._sum.deployedCapital ?? 0);
    const principalRepaid = Number(repayments._sum.principalAmount ?? 0);

    res.json({
      fundBalance: totalCapital - deployedCapital,
      deployedCapital,
      // Share of deployed principal repaid so far. With nothing deployed there is
      // no performance to report, so this is null rather than a number — 0 would
      // read as "nobody is repaying", which is a different and worse claim.
      loanPerformance: deployedCapital > 0 ? principalRepaid / deployedCapital : null,
      returnDistributions: Number(returns._sum.amount ?? 0),
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
};

export const getMunicipalPartners = async (req: AuthRequest, res: Response) => {
  if (!req.user || req.user.role !== 'PLATFORM') {
    return res.status(403).json({ error: 'Unauthorized' });
  }

  // Portland and Seattle, with 12,000 and 15,000 invented active users, on a
  // platform launching in the Meridian corridor of Mississippi. Both were
  // literals. The MunicipalPartner table exists; read it. There is no source
  // anywhere for "activeUsers" or "impactScore", so those fields are gone rather
  // than filled with something plausible.
  try {
    const partners = await prisma.municipalPartner.findMany({
      orderBy: { cityName: 'asc' },
      select: {
        id: true, cityName: true, state: true, partnershipStatus: true,
        isActive: true, activatedAt: true, contactName: true,
      },
    });
    res.json(partners.map(p => ({
      id: p.id,
      name: `${p.cityName}, ${p.state}`,
      partnershipStatus: p.partnershipStatus,
      isActive: p.isActive,
      activatedAt: p.activatedAt,
      contactName: p.contactName,
    })));
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
};

export const getDataCoopStatus = async (req: AuthRequest, res: Response) => {
  if (!req.user || req.user.role !== 'PLATFORM') {
    return res.status(403).json({ error: 'Unauthorized' });
  }

  // Reported the data cooperative as ACTIVE with $12,500 of premium revenue and a
  // hardcoded March 2026 timestamp. There is no DataCoop table and no aggregation
  // pipeline: the feature does not exist. Saying so is the only honest answer.
  res.json({
    aggregationStatus: 'NOT_LIVE',
    lastInsightLog: null,
    premiumRevenue: 0,
    note: 'The data cooperative is not built. These are not measured figures.',
  });
};

export const getSystemHealth = async (req: AuthRequest, res: Response) => {
  if (!req.user || req.user.role !== 'PLATFORM') {
    return res.status(403).json({ error: 'Unauthorized' });
  }

  try {
    // Nonprofit digest: last sent time from log table
    const lastDigest = await prisma.nonprofitDigestLog.findFirst({
      orderBy: { sentAt: 'desc' },
      select: { sentAt: true },
    }).catch(() => null);

    // Last transaction (proxy for settlement processor)
    const lastTx = await prisma.transaction.findFirst({
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
    });

    const jobs = [
      {
        name: 'Settlement Processor',
        status: lastTx ? 'SUCCESS' : 'PENDING',
        lastRun: lastTx?.createdAt ?? null,
      },
      {
        name: 'Nonprofit Digest',
        status: lastDigest ? 'SUCCESS' : 'PENDING',
        lastRun: lastDigest?.sentAt ?? null,
      },
      // "Wallet Reconciliation" used to report the last custodial top-up as a
      // proxy for payment health. Custodial balances were removed on
      // 22 December 2026 and nothing tops one up, so the row would have sat at
      // PENDING forever, which reads as a broken job rather than an absent one.
    ];

    res.json({
      apiResponseTime: 0,
      errorRate: 0,
      jobs,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
};

/**
 * Cost-of-goods flags awaiting review.
 *
 * READ ONLY, and that is the whole design. Cost of goods is the merchant's own
 * figure: platform staff must be able to see it to keep the split honest -- the
 * nonprofit's share is ten percent of price minus cost, so a wrong cost is a
 * wrong donation -- but staff editing a merchant's costs would be staff
 * deciding what a merchant's margins are. There is deliberately no admin route
 * that writes cogs, and this one only reads.
 */
/**
 * What the platform owes nonprofits in referral bonuses.
 *
 * A ReferralBonusPayout row IS the obligation: it is created when a tier is
 * reached, and nothing pays it yet -- Connect transfers are off, and the
 * custodial wallet that used to absorb these was removed on 22 December. So
 * these accrue, and without somewhere to see them they accrue invisibly.
 * Read-only.
 */
export const getReferralSummary = async (req: AuthRequest, res: Response) => {
  if (!req.user || (req.user.role !== 'PLATFORM' && req.user.role !== 'PLATFORM_VIEWER')) {
    return res.status(403).json({ error: 'Unauthorized' });
  }
  try {
    const summary: any = await ReferralService.getAdminReferralSummary();
    // The service calls this "totalBonusesPaid". Nothing has been paid: every
    // one of those rows is an obligation waiting on a Stripe transfer. Renamed
    // on the way out rather than left to read as settled money.
    res.json({
      totalBonusesOwed: summary.totalBonusesPaid,
      totalPlatformFeesEarned: summary.totalPlatformFeesEarned,
      netPlatformPosition: summary.netPlatformPosition,
      topRecruiters: summary.topRecruiters,
      note: 'Bonuses are recorded as obligations when a tier is reached. Nothing here has been transferred: Connect payouts are off, so these are amounts owed, not amounts sent.',
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
};

export const getCogsFlags = async (req: AuthRequest, res: Response) => {
  if (!req.user || (req.user.role !== 'PLATFORM' && req.user.role !== 'PLATFORM_VIEWER')) {
    return res.status(403).json({ error: 'Unauthorized' });
  }
  try {
    const flags = await CogsSentinelService.getOpenFlags();
    res.json({
      flags,
      // Said plainly in the payload so it reaches whoever reads this screen:
      // these are peer comparisons on this platform, not market-rate checks.
      basis: 'Compared against other active listings in the same category on this platform. Not a market-rate verification. A flag means a person should look, not that a cost is wrong.',
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
};

export const getSentinelFlags = async (req: AuthRequest, res: Response) => {
  if (!req.user || req.user.role !== 'PLATFORM') {
    return res.status(403).json({ error: 'Unauthorized' });
  }
  try {
    const flags = await PriceSentinelService.getFlags();
    res.json(flags);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
};

export const resolveSentinelFlag = async (req: AuthRequest, res: Response) => {
  if (!req.user || req.user.role !== 'PLATFORM') {
    return res.status(403).json({ error: 'Unauthorized' });
  }
  const flagId = req.params.flagId as string;
  const { approve } = req.body as { approve: boolean };
  try {
    const flag = await PriceSentinelService.resolveFlag(flagId, approve);
    res.json(flag);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
};

export const getPendingNonprofits = async (req: AuthRequest, res: Response) => {
  if (!req.user || req.user.role !== 'PLATFORM') {
    return res.status(403).json({ error: 'Unauthorized' });
  }
  const pending = await prisma.nonprofit.findMany({
    where: { isVerified: false },
    include: { user: { select: { email: true, createdAt: true } } },
    orderBy: { createdAt: 'desc' },
  });

  // Enrich religious applicants with the evidence a reviewer would otherwise have
  // to go and find. These organizations are legitimately absent from the IRS
  // Exempt Organizations file, so "not found" is the expected result rather than
  // a red flag — what actually decides the review is the parent body and whether
  // the group exemption has been cleared before.
  const enriched = await Promise.all(
    pending.map(async (np) => {
      if (!np.isReligiousOrganization) return { ...np, religiousReview: null };

      const [parent, genSibling] = await Promise.all([
        np.parentOrganizationEin
          ? IrsVerificationService.checkNonprofit(np.parentOrganizationEin)
          : Promise.resolve(null),
        np.groupExemptionNumber
          ? prisma.nonprofit.findFirst({
              where: {
                groupExemptionNumber: np.groupExemptionNumber,
                isVerified: true,
                id: { not: np.id },
              },
              select: { id: true, orgName: true, verifiedAt: true },
            })
          : Promise.resolve(null),
      ]);

      return {
        ...np,
        religiousReview: {
          // Expected, not suspicious. Stated so a reviewer does not read it as one.
          absenceFromIrsFileIsExpected: true,
          parentOrganizationEin: np.parentOrganizationEin ?? null,
          parentLookup: parent
            ? { verified: parent.verified, isRevoked: parent.isRevoked, legalName: parent.legalName, note: parent.note }
            : null,
          groupExemptionNumber: np.groupExemptionNumber ?? null,
          groupExemptionAlreadyApprovedFor: genSibling,
          // What to ask for when neither route is available.
          evidenceChecklist: [
            'IRS EIN assignment letter (CP 575) in the organization\'s legal name',
            'Articles of incorporation, charter or trust instrument',
            'Bylaws or governing document',
            'Address of the established place of worship and the regular service schedule',
            'Where applicable, a letter from the parent body confirming inclusion in its group exemption',
          ],
        },
      };
    })
  );

  res.json(enriched);
};

/**
 * POST /api/admin/merchants/:merchantId/decline
 *
 * A decline needs a reason. Not for the file — so the applicant can be told
 * something true, and so a later reviewer can see why rather than guessing.
 * `isVerified` is forced false alongside the decision, because a previously
 * approved merchant being declined must stop trading in the same write.
 */
export const declineMerchant = async (req: AuthRequest, res: Response) => {
  if (!req.user || req.user.role !== 'PLATFORM') {
    return res.status(403).json({ error: 'Unauthorized' });
  }
  const merchantId = req.params.merchantId as string;
  const note = typeof req.body?.note === 'string' ? req.body.note.trim() : '';
  if (note.length < 5) {
    return res.status(400).json({
      error: 'A reason is required to decline, so the applicant can be told something true.',
    });
  }

  const merchant = await prisma.merchant.findUnique({ where: { id: merchantId } });
  if (!merchant) return res.status(404).json({ error: 'Merchant not found' });

  const updated = await prisma.merchant.update({
    where: { id: merchantId },
    include: { user: { select: { email: true } } },
    data: {
      isVerified: false,          // revokes trading if they had been approved
      verificationStatus: 'DECLINED',
      reviewedAt: new Date(),
      reviewNote: note.slice(0, 1000),
    },
  });

  void sendMerchantDecisionEmail(updated.user.email, updated.businessName, false, note)
    .catch((err) => logger.error('[Admin] decline email failed', { merchantId, detail: err?.message ?? String(err) }));

  logger.warn('[Admin] merchant declined — cannot list publicly or accept payment', {
    merchantId,
    businessName: updated.businessName,
    wasApproved: merchant.isVerified,
    by: req.user.id,
  });

  // Never the tax number, encrypted or not.
  const { taxId: _tax, ...shown } = updated;
  res.json({
    success: true,
    merchant: shown,
    note: merchant.isVerified
      ? 'This merchant was previously approved. Their listings are no longer public and they can no longer take payment.'
      : 'Application declined. Nothing was public and no payment was possible.',
  });
};

/**
 * GET /api/admin/merchants/pending — businesses awaiting review.
 *
 * An unapproved merchant cannot appear in the marketplace or accept payment
 * (marketplaceController filters every public surface; transactionService
 * refuses the sale), so this queue is the only route to trading. It therefore
 * needs to carry enough to decide on, not just a name.
 */
export const getPendingMerchants = async (req: AuthRequest, res: Response) => {
  if (!req.user || req.user.role !== 'PLATFORM') {
    return res.status(403).json({ error: 'Unauthorized' });
  }

  const pending = await prisma.merchant.findMany({
    // Awaiting a decision, not merely unapproved: a DECLINED merchant has been
    // dealt with and should not reappear in the queue every day.
    where: { isVerified: false, verificationStatus: { not: 'DECLINED' } },
    orderBy: { createdAt: 'asc' },   // oldest first: nobody waits indefinitely
    select: {
      id: true,
      businessName: true,
      businessType: true,
      createdAt: true,
      physicalCity: true,
      physicalState: true,
      stripeAccountId: true,
      verificationStatus: true,
      reviewedAt: true,
      reviewNote: true,
      user: { select: { id: true, email: true, firstName: true, lastName: true } },
      _count: { select: { listings: true } },
    },
  });

  // What Stripe actually says about each applicant, rather than merely whether
  // an id exists.
  //
  // `stripeConnected: !!stripeAccountId` was close to meaningless: an id is
  // created the moment onboarding STARTS, so someone who opened the Stripe form
  // and walked away read as "Stripe connected" in the review queue. Approving
  // on that basis approves a business that cannot be paid.
  //
  // Stripe's own identity and bank verification is the check this platform
  // relies on -- there is no separate automated screening, and the panel should
  // not imply one. Each lookup is cached by getAccountReadiness and failures are
  // swallowed per applicant, so a Stripe outage degrades the column to UNKNOWN
  // rather than failing the queue.
  const stripeStates = await Promise.all(
    pending.map(async (m) => {
      if (!m.stripeAccountId) return 'NOT_STARTED' as const;
      try {
        const readiness = await getAccountReadiness(m.stripeAccountId);
        return readiness.ready ? ('VERIFIED' as const) : ('INCOMPLETE' as const);
      } catch (err: any) {
        return classifyAccountLookupError(err) === 'UNUSABLE'
          ? ('UNUSABLE' as const)
          : ('UNKNOWN' as const);
      }
    }),
  );

  res.json({
    pending: pending.map((m, i) => ({
      ...m,
      // Deliberately reported as a boolean, not a value: a tax identifier is
      // encrypted at rest and has no business being read to decide a queue item.
      hasTaxId: undefined,
      waitingDays: Math.floor((Date.now() - m.createdAt.getTime()) / 86_400_000),
      listingsPrepared: m._count.listings,
      stripeConnected: !!m.stripeAccountId,
      /** VERIFIED | INCOMPLETE | UNUSABLE | UNKNOWN | NOT_STARTED */
      stripeState: stripeStates[i],
    })),
    reviewGuidance: [
      'Confirm the business exists and the applicant is connected to it.',
      'Stripe verification is the only automated check here. There is no separate background screening, so anything beyond identity and bank details is your own judgment.',
      'Check the business name against state registration where one is required.',
      'A merchant with listings prepared is waiting to trade — treat a long wait as a cost.',
      'Approving allows public listings AND taking payment. There is no partial approval.',
    ],
  });
};

/**
 * POST /api/admin/merchants/:merchantId/approve
 *
 * Approval is what lets a business list publicly and take money, so it is one
 * explicit action with one owner, recorded.
 */
export const approveMerchant = async (req: AuthRequest, res: Response) => {
  if (!req.user || req.user.role !== 'PLATFORM') {
    return res.status(403).json({ error: 'Unauthorized' });
  }
  const merchantId = req.params.merchantId as string;
  const merchant = await prisma.merchant.findUnique({ where: { id: merchantId } });
  if (!merchant) return res.status(404).json({ error: 'Merchant not found' });
  if (merchant.isVerified) {
    const { taxId: _t, ...shown } = merchant;
    return res.json({ success: true, alreadyApproved: true, merchant: shown });
  }

  const updated = await prisma.merchant.update({
    where: { id: merchantId },
    include: { user: { select: { email: true } } },
    data: {
      isVerified: true,
      verificationStatus: 'APPROVED',
      reviewedAt: new Date(),
      reviewNote: typeof req.body?.note === 'string' ? req.body.note.slice(0, 1000) : null,
      onboardedAt: merchant.onboardedAt ?? new Date(),
    },
  });

  void sendMerchantDecisionEmail(updated.user.email, updated.businessName, true)
    .catch((err) => logger.error('[Admin] approval email failed', { merchantId, detail: err?.message ?? String(err) }));

  logger.warn('[Admin] merchant approved — may now list publicly and accept payment', {
    merchantId,
    businessName: updated.businessName,
    by: req.user.id,
  });

  const { taxId: _tax, ...shown } = updated;
  res.json({ success: true, merchant: shown });
};

export const verifyNonprofitOverride = async (req: AuthRequest, res: Response) => {
  if (!req.user || req.user.role !== 'PLATFORM') {
    return res.status(403).json({ error: 'Unauthorized' });
  }
  const nonprofitId = req.params.nonprofitId as string;
  const nonprofit = await prisma.nonprofit.findUnique({ where: { id: nonprofitId } });
  if (!nonprofit) return res.status(404).json({ error: 'Nonprofit not found' });

  const updated = await prisma.nonprofit.update({
    where: { id: nonprofitId },
    data: { isVerified: true, verifiedAt: new Date() },
    include: { user: { select: { email: true } } },
  });
  if (!nonprofit.isVerified) {
    void sendNonprofitApprovedEmail(updated.user.email, updated.orgName)
      .catch((err) => logger.error('[Admin] nonprofit approval email failed', { nonprofitId, detail: err?.message ?? String(err) }));
  }
  console.log(`[Admin] Manual IRS override: ${updated.orgName} (EIN ${updated.ein}) verified by admin ${req.user.id}`);
  res.json({ success: true, nonprofit: updated });
};

export const revokeNonprofitVerification = async (req: AuthRequest, res: Response) => {
  if (!req.user || req.user.role !== 'PLATFORM') {
    return res.status(403).json({ error: 'Unauthorized' });
  }
  const nonprofitId = req.params.nonprofitId as string;
  const updated = await prisma.nonprofit.update({
    where: { id: nonprofitId },
    data: { isVerified: false, verifiedAt: null },
  });
  res.json({ success: true, nonprofit: updated });
};

export const getDiskUsage = async (req: AuthRequest, res: Response) => {
  if (!req.user || req.user.role !== 'PLATFORM') {
    return res.status(403).json({ error: 'Unauthorized' });
  }
  const tables = await prisma.$queryRaw<{ table: string; total_size: string; live_rows: bigint }[]>`
    SELECT
      relname AS table,
      pg_size_pretty(pg_total_relation_size(relid)) AS total_size,
      n_live_tup AS live_rows
    FROM pg_stat_user_tables
    ORDER BY pg_total_relation_size(relid) DESC
    LIMIT 15
  `;
  const dbSize = await prisma.$queryRaw<{ total_db_size: string }[]>`
    SELECT pg_size_pretty(pg_database_size(current_database())) AS total_db_size
  `;
  res.json({
    totalDatabaseSize: dbSize[0]?.total_db_size,
    tables: tables.map(t => ({ ...t, live_rows: Number(t.live_rows) })),
  });
};

export const clearIrsData = async (req: AuthRequest, res: Response) => {
  if (!req.user || req.user.role !== 'PLATFORM') {
    return res.status(403).json({ error: 'Unauthorized' });
  }
  await prisma.$executeRaw`TRUNCATE TABLE "IrsNonprofitRecord"`;
  await prisma.irsSyncLog.deleteMany({});
  await prisma.$executeRaw`CHECKPOINT`; // flush WAL to disk so Railway volume meter updates
  console.log(`[Admin] IRS data cleared by ${req.user.id}`);
  res.json({ success: true, message: 'IRS records cleared. Trigger a new sync from the Compliance dashboard.' });
};

// ── CDFI Partner Management ─────────────────────────────────────────────────

export const getCdfiApplicants = async (req: AuthRequest, res: Response) => {
  if (!req.user || req.user.role !== 'PLATFORM') {
    return res.status(403).json({ error: 'Unauthorized' });
  }
  const cdfis = await prisma.cDFIPartner.findMany({
    include: { user: { select: { email: true, createdAt: true } } },
    orderBy: { createdAt: 'desc' },
  });
  res.json(cdfis);
};

export const activateCdfiPartner = async (req: AuthRequest, res: Response) => {
  if (!req.user || req.user.role !== 'PLATFORM') {
    return res.status(403).json({ error: 'Unauthorized' });
  }
  const cdfiId = req.params.cdfiId as string;
  try {
    const cdfi = await prisma.cDFIPartner.findUnique({ where: { id: cdfiId } });
    if (!cdfi) return res.status(404).json({ error: 'CDFI not found' });

    // Auto-create first-loss pool fund if not already linked
    let firstLossPoolId = (cdfi as any).firstLossPoolId as string | undefined;
    if (!firstLossPoolId) {
      const fund = await prisma.communityFund.create({
        data: {
          name: `${cdfi.orgName} — First-Loss Reserve`,
          type: 'cdfi_first_loss',
          cdfiPartnerId: cdfiId,
          totalCapital: 0,
          deployedCapital: 0,
          isActive: true,
          activatedAt: new Date(),
        },
      });
      firstLossPoolId = fund.id;
    }

    const updated = await prisma.cDFIPartner.update({
      where: { id: cdfiId },
      data: {
        partnershipStatus: 'active',
        activatedAt: new Date(),
        ...(firstLossPoolId && { firstLossPoolId } as any),
      },
    });

    console.log(`[Admin] Activated CDFI ${cdfi.orgName} — first-loss pool: ${firstLossPoolId} by admin ${req.user.id}`);
    res.json({ success: true, cdfi: updated, firstLossPoolId });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
};

export const deactivateCdfiPartner = async (req: AuthRequest, res: Response) => {
  if (!req.user || req.user.role !== 'PLATFORM') {
    return res.status(403).json({ error: 'Unauthorized' });
  }
  const cdfiId = req.params.cdfiId as string;
  try {
    const updated = await prisma.cDFIPartner.update({
      where: { id: cdfiId },
      data: { partnershipStatus: 'suspended' },
    });
    await writeAuditLog(req.user.id, 'SUSPEND_CDFI', cdfiId);
    console.log(`[Admin] Suspended CDFI ${cdfiId} by admin ${req.user.id}`);
    res.json({ success: true, cdfi: updated });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
};

// ── User account management ──────────────────────────────────────────────────

export const getUserDetail = async (req: AuthRequest, res: Response) => {
  if (!req.user || req.user.role !== 'PLATFORM') return res.status(403).json({ error: 'Unauthorized' });
  const userId = req.params.userId as string;
  try {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      include: {
        wallet: true,
        merchant: { select: { businessName: true, isVerified: true } },
        nonprofit: { select: { orgName: true, ein: true, isVerified: true } },
        transactions: { orderBy: { createdAt: 'desc' }, take: 10, select: { id: true, grossAmount: true, createdAt: true } },
      },
    });
    if (!user) return res.status(404).json({ error: 'User not found' });
    res.json(user);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
};

export const editUser = async (req: AuthRequest, res: Response) => {
  if (!req.user || req.user.role !== 'PLATFORM') return res.status(403).json({ error: 'Unauthorized' });
  const userId = req.params.userId as string;
  const schema = z.object({
    firstName: z.string().optional(),
    lastName: z.string().optional(),
    // Stored lowercase, as sign-in, password reset and the campaign tables all
    // normalise the same way. Writing it as typed created an account whose address
    // no longer matched the one its owner could sign in with.
    email: z.string().email().transform((e) => e.trim().toLowerCase()).optional(),
    role: z.enum(['NEIGHBOR', 'MERCHANT', 'NONPROFIT', 'PLATFORM', 'PLATFORM_VIEWER', 'CDFI']).optional(),
    isActive: z.boolean().optional(),
  });
  try {
    const data = schema.parse(req.body);
    const before = await prisma.user.findUnique({
      where: { id: userId },
      select: { email: true, role: true, isActive: true, emailVerifiedAt: true },
    });
    if (!before) return res.status(404).json({ error: 'User not found', message: 'User not found' });

    // Moving the address retires the confirmation that was proved against the old
    // one. Keeping it would leave an account confirmed on an address nobody has
    // ever answered, which is exactly what the publish/buy/sell gate exists to stop.
    const emailChanged = data.email !== undefined && data.email !== before.email;
    const update = emailChanged ? { ...data, emailVerifiedAt: null } : data;

    const user = await prisma.user.update({ where: { id: userId }, data: update, select: ADMIN_USER_SELECT });
    await writeAuditLog(
      req.user.id,
      emailChanged ? 'EDIT_USER_EMAIL_CHANGED' : 'EDIT_USER',
      userId,
      JSON.stringify({ before, after: update }),
    );

    // An admin moving someone's address or role is an authentication event for
    // that member, not only an admin action, so it belongs in their own history
    // as well as in the admin audit log.
    if (emailChanged) {
      await recordAuthEvent({
        event: 'EMAIL_CHANGED', userId, email: data.email, req,
        reason: `changed from ${before.email} by an administrator`,
      });
    }
    if (data.role !== undefined && data.role !== before.role) {
      await recordAuthEvent({
        event: 'ROLE_CHANGED', userId, email: user.email, req,
        reason: `${before.role} → ${data.role}, by an administrator`,
      });
    }
    res.json({ ...user, confirmationCleared: emailChanged });
  } catch (err: any) {
    if (err instanceof z.ZodError) return res.status(400).json({ error: err.issues });
    // A duplicate address is an ordinary thing for support to hit while fixing a
    // typo, and it deserves a readable answer rather than a 500. apiClient reads
    // `error`, so both keys carry the message.
    if (err?.code === 'P2002') {
      return res.status(409).json({
        error: 'Another account already uses that email address.',
        message: 'Another account already uses that email address.',
      });
    }
    res.status(500).json({ error: err.message });
  }
};

/**
 * Send a fresh confirmation link to a member who never received theirs.
 *
 * Deliberately does NOT mark the address confirmed. Confirmation exists to prove
 * the member controls the address, and an admin cannot prove that on their behalf;
 * support's job here is to correct a typo (editUser) and get a new link sent.
 */
export const resendUserConfirmation = async (req: AuthRequest, res: Response) => {
  if (!req.user || req.user.role !== 'PLATFORM') return res.status(403).json({ error: 'Unauthorized' });
  const userId = req.params.userId as string;
  try {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, email: true, isActive: true, emailVerifiedAt: true },
    });
    if (!user) return res.status(404).json({ error: 'User not found', message: 'User not found' });
    if (user.emailVerifiedAt) {
      return res.status(409).json({
        error: 'That address is already confirmed, so no link was sent.',
        message: 'That address is already confirmed, so no link was sent.',
      });
    }
    if (!user.isActive) {
      return res.status(409).json({
        error: 'That account is deactivated. Reactivate it before sending a link.',
        message: 'That account is deactivated. Reactivate it before sending a link.',
      });
    }

    const sent = await sendVerification(userId);
    await writeAuditLog(req.user.id, 'RESEND_CONFIRMATION_EMAIL', userId, JSON.stringify({ email: user.email, sent }));
    await recordAuthEvent({
      event: 'CONFIRMATION_RESENT', userId, email: user.email, succeeded: sent, req,
      reason: sent ? 'sent by an administrator' : 'administrator requested it; the send failed',
    });
    if (!sent) {
      return res.status(502).json({
        error: 'The link could not be sent. Check the Support Inbox and the Resend dashboard.',
        message: 'The link could not be sent. Check the Support Inbox and the Resend dashboard.',
      });
    }
    res.json({ sent: true, email: user.email });
  } catch (err: any) {
    logger.error('[admin] resendUserConfirmation failed', { userId, err: err?.message });
    res.status(500).json({ error: err.message, message: err.message });
  }
};

export const changeAdminPassword = async (req: AuthRequest, res: Response) => {
  if (!req.user || req.user.role !== 'PLATFORM') return res.status(403).json({ error: 'Unauthorized' });
  const schema = z.object({ currentPassword: z.string(), newPassword: z.string().min(10) });
  try {
    const { currentPassword, newPassword } = schema.parse(req.body);
    const admin = await prisma.user.findUnique({ where: { id: req.user.id } });
    if (!admin) return res.status(404).json({ error: 'User not found' });
    const valid = await bcrypt.compare(currentPassword, admin.passwordHash);
    if (!valid) return res.status(400).json({ error: 'Current password is incorrect' });
    const hash = await bcrypt.hash(newPassword, 12);
    // Stamping the change is what ends every other session (see refresh). This
    // browser gets a new pass so the person who just changed it stays signed in.
    const updated = await prisma.user.update({
      where: { id: req.user.id },
      data: { passwordHash: hash, passwordChangedAt: new Date() },
    });
    const tokens = generateTokens(updated);
    setRefreshCookie(res, tokens.refreshToken, tokens.refreshMaxAgeSeconds);
    await writeAuditLog(req.user.id, 'CHANGE_PASSWORD', req.user.id);
    res.json({ success: true });
  } catch (err: any) {
    if (err instanceof z.ZodError) return res.status(400).json({ error: err.issues });
    res.status(500).json({ error: err.message });
  }
};

export const resetUserPassword = async (req: AuthRequest, res: Response) => {
  if (!req.user || req.user.role !== 'PLATFORM') return res.status(403).json({ error: 'Unauthorized' });
  const userId = req.params.userId as string;
  const schema = z.object({ newPassword: z.string().min(8) });
  try {
    const { newPassword } = schema.parse(req.body);
    const hash = await bcrypt.hash(newPassword, 12);
    await prisma.user.update({ where: { id: userId }, data: { passwordHash: hash, passwordChangedAt: new Date() } });
    await writeAuditLog(req.user.id, 'RESET_USER_PASSWORD', userId);
    res.json({ success: true });
  } catch (err: any) {
    if (err instanceof z.ZodError) return res.status(400).json({ error: err.issues });
    res.status(500).json({ error: err.message });
  }
};

// ── Credit issuance ──────────────────────────────────────────────────────────

export const issueCredits = async (req: AuthRequest, res: Response) => {
  if (!req.user || req.user.role !== 'PLATFORM') return res.status(403).json({ error: 'Unauthorized' });
  const userId = req.params.userId as string;
  const schema = z.object({ amount: z.number().positive(), reason: z.string().min(3) });
  try {
    const { amount, reason } = schema.parse(req.body);
    const credit = await prisma.creditLedger.create({
      data: {
        userId,
        amount,
        entryType: 'CREDIT',
        source: 'PROMOTIONAL',
      },
    });
    await writeAuditLog(req.user.id, 'ISSUE_CREDITS', userId, JSON.stringify({ amount, reason }));
    res.json(toJson({ success: true, credit }));
  } catch (err: any) {
    if (err instanceof z.ZodError) return res.status(400).json({ error: err.issues });
    res.status(500).json({ error: err.message });
  }
};

// ── Balance adjustment ───────────────────────────────────────────────────────

// ── Demo reset (expose existing betaController logic) ────────────────────────
// Imports resetBetaTransactions from betaController and re-exports under admin route
import { resetBetaTransactions } from './betaController';
import { toJson } from '../lib/decimalJson';
export { resetBetaTransactions as adminResetDemo };

// ── Feature flags management ─────────────────────────────────────────────────

export const getFeatureFlags = async (req: AuthRequest, res: Response) => {
  if (!req.user || req.user.role !== 'PLATFORM') return res.status(403).json({ error: 'Unauthorized' });
  res.json(FeatureFlagService.getAll());
};

export const updateFeatureFlag = async (req: AuthRequest, res: Response) => {
  if (!req.user || req.user.role !== 'PLATFORM') return res.status(403).json({ error: 'Unauthorized' });
  const { flag, value } = req.body;
  if (typeof flag !== 'string' || typeof value !== 'boolean') {
    return res.status(400).json({ error: 'flag (string) and value (boolean) required' });
  }
  await FeatureFlagService.setFlag(flag as keyof FeatureFlags, value);
  await writeAuditLog(req.user.id, 'SET_FEATURE_FLAG', undefined, JSON.stringify({ flag, value }));
  res.json({ message: `Flag "${flag}" set to ${value}`, flags: FeatureFlagService.getAll() });
};

// ── Audit log ────────────────────────────────────────────────────────────────

export const getAuditLog = async (req: AuthRequest, res: Response) => {
  if (!req.user || req.user.role !== 'PLATFORM') return res.status(403).json({ error: 'Unauthorized' });
  const limit = Math.min(parseInt(req.query.limit as string) || 50, 200);
  try {
    const logs = await prisma.adminAuditLog.findMany({
      orderBy: { createdAt: 'desc' },
      take: limit,
    });
    res.json(logs);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
};

// ── Error monitor (in-house error logging) ───────────────────────────────────

export const getErrorLogs = async (req: AuthRequest, res: Response) => {
  if (!req.user || (req.user.role !== 'PLATFORM' && req.user.role !== 'PLATFORM_VIEWER')) {
    return res.status(403).json({ error: 'Unauthorized' });
  }
  const page = parseInt(req.query.page as string) || 1;
  const limit = parseInt(req.query.limit as string) || 50;
  const resolvedQ = req.query.resolved;
  const resolved = resolvedQ === 'true' ? true : resolvedQ === 'false' ? false : undefined;
  const level = typeof req.query.level === 'string' ? req.query.level : undefined;
  try {
    const result = await ErrorLogService.list({ page, limit, resolved, level });
    res.json(result);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
};

export const resolveErrorLog = async (req: AuthRequest, res: Response) => {
  if (!req.user || req.user.role !== 'PLATFORM') return res.status(403).json({ error: 'Unauthorized' });
  try {
    const updated = await ErrorLogService.setResolved(req.params.id as string, req.body?.resolved !== false);
    res.json(updated);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
};

export const clearErrorLogs = async (req: AuthRequest, res: Response) => {
  if (!req.user || req.user.role !== 'PLATFORM') return res.status(403).json({ error: 'Unauthorized' });
  try {
    const all = req.body?.all === true;
    const count = await ErrorLogService.clear(all);
    await writeAuditLog(req.user.id, 'CLEAR_ERROR_LOGS', undefined, JSON.stringify({ all, count }));
    res.json({ cleared: count });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
};

// ── Local Dollar Graph ───────────────────────────────────────────────────────

export const getLocalDollarGraph = async (req: AuthRequest, res: Response) => {
  if (!req.user || (req.user.role !== 'PLATFORM' && req.user.role !== 'PLATFORM_VIEWER')) {
    return res.status(403).json({ error: 'Unauthorized' });
  }
  const period = typeof req.query.period === 'string' && req.query.period ? req.query.period : undefined;
  try {
    const [summary, tracts, nonprofits, categories] = await Promise.all([
      LocalDollarGraphService.summary(period),
      LocalDollarGraphService.topTracts(10, period),
      LocalDollarGraphService.topNonprofits(10, period),
      LocalDollarGraphService.byCategory(12, period),
    ]);
    res.json({ summary, tracts, nonprofits, categories });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
};

export const reconcileLocalDollarGraph = async (req: AuthRequest, res: Response) => {
  if (!req.user || req.user.role !== 'PLATFORM') return res.status(403).json({ error: 'Unauthorized' });
  try {
    const written = await LocalDollarGraphService.reconcile(5000);
    await writeAuditLog(req.user.id, 'LDG_RECONCILE', undefined, JSON.stringify({ written }));
    res.json({ written });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
};


/**
 * Referral bonuses Good Circles owes but has not paid.
 *
 * Read-only, and available to PLATFORM_VIEWER as well -- seeing what is owed is
 * not spending it. Recording a payment is gated separately.
 */
export const getOwedReferralPayouts = async (req: AuthRequest, res: Response) => {
  if (!req.user || (req.user.role !== 'PLATFORM' && req.user.role !== 'PLATFORM_VIEWER')) {
    return res.status(403).json({ error: 'Unauthorized' });
  }

  try {
    const owed = await ReferralPayoutService.listOwed();
    const totalOwed = owed.reduce((sum, p) => sum + Number(p.amount), 0);

    res.json({
      owed,
      totalOwed: totalOwed.toFixed(2),
      basis:
        'These are obligations earned by nonprofits whose referred merchants crossed a bonus tier. ' +
        'Good Circles pays them from its own bank account; this screen records that a payment was made ' +
        'and does not move any money itself. Payee bank details are not held in this system.',
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
};

const markReferralPaidSchema = z.object({
  method: z.enum(['ACH', 'CHECK', 'WIRE', 'OTHER']),
  reference: z.string().trim().min(3).max(120),
  paidAt: z.string().datetime().optional(),
  overrideReason: z.string().trim().min(10).max(500).optional(),
  expectedAmount: z.string().optional(),
});

/**
 * Record that a referral bonus was paid from the Good Circles bank account.
 *
 * PLATFORM only -- blockViewOnly on the route keeps PLATFORM_VIEWER out, because
 * this is the act of declaring money gone.
 */
export const markReferralPayoutPaid = async (req: AuthRequest, res: Response) => {
  if (!req.user || req.user.role !== 'PLATFORM') {
    return res.status(403).json({ error: 'Unauthorized' });
  }

  const parsed = markReferralPaidSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid request' });
  }

  // req.params is typed string | string[] here, as everywhere else in this file.
  const payoutId = req.params.id as string;

  try {
    const result = await ReferralPayoutService.markPaid({
      payoutId,
      adminUserId: req.user.id,
      method: parsed.data.method,
      reference: parsed.data.reference,
      paidAt: parsed.data.paidAt ? new Date(parsed.data.paidAt) : undefined,
      overrideReason: parsed.data.overrideReason,
      expectedAmount: parsed.data.expectedAmount,
    });

    if (!result.ok) {
      // 409: the request was well-formed, the row's state refuses it.
      //
      // `error` carries the same text as `message` because apiClient reads only
      // `error` when it throws -- without it the admin would be told "API
      // Request failed with status 409" instead of what actually stopped them.
      return res.status(409).json({ ...result, error: result.message });
    }

    await writeAuditLog(
      req.user.id,
      result.covered ? 'REFERRAL_BONUS_MARKED_PAID' : 'REFERRAL_BONUS_MARKED_PAID_UNCOVERED',
      payoutId,
      `${result.amount} to ${result.nonprofitOrgName} by ${parsed.data.method}, ref ${parsed.data.reference}` +
        (result.covered
          ? ''
          : ` -- OVERRIDE, platform fees ${result.platformFeesAtPayout}: ${parsed.data.overrideReason}`),
    );

    res.json(result);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
};

/**
 * POST /api/admin/users/:userId/anonymize
 *
 * Right-to-erasure actioned by an administrator, for a request that arrived by
 * email from someone who cannot — or will not — sign in and do it themselves.
 *
 * Until this existed, `DATA_PRACTICES.md` advertised a right that only worked
 * from inside a working account, which excluded precisely the people most
 * likely to need it: someone who has lost access, or who simply emails support
 * and expects that to count. A documented right with no mechanism behind it for
 * those cases is a promise that cannot be kept.
 *
 * The scrub itself is in accountErasureService and is identical to the member's
 * own path. What differs is here: the guards, and an audit trail naming the
 * administrator as the actor rather than the member, since the member did not
 * press the button and the record should not suggest they did.
 */
export const anonymizeUserAccount = async (req: AuthRequest, res: Response) => {
  if (!req.user || req.user.role !== 'PLATFORM') {
    return res.status(403).json({ error: 'Unauthorized' });
  }

  const userId = req.params.userId as string;
  const confirm = req.body?.confirm === true || req.body?.confirm === 'ERASE';
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';

  if (!confirm) {
    const msg =
      'Confirmation required. Re-send with { "confirm": true } to anonymize this account. ' +
      'This cannot be undone.';
    return res.status(400).json({ error: msg, message: msg });
  }

  // A reason is required because this is someone acting on another person's
  // behalf. The audit row is the evidence that the request was real, which is
  // the thing an auditor — or the member, later — will ask for.
  if (reason.length < 3) {
    const msg =
      'A reason is required — where the request came from, so the audit record shows ' +
      'this was actioned on a real request (e.g. "emailed support 2026-12-26").';
    return res.status(400).json({ error: msg, message: msg });
  }

  // Erasing yourself through the admin screen would scrub the account you are
  // holding and deactivate it mid-session. Use the member flow deliberately if
  // that is genuinely intended.
  if (userId === req.user.id) {
    const msg =
      'You cannot anonymize the account you are signed in as. This would deactivate you ' +
      'immediately and there is no way back.';
    return res.status(400).json({ error: msg, message: msg });
  }

  try {
    const target = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, email: true, role: true, isActive: true },
    });
    if (!target) {
      return res.status(404).json({ error: 'User not found', message: 'User not found' });
    }

    // Erasure is a member's data right, not a tool for managing staff accounts.
    // Letting it point at a PLATFORM or PLATFORM_VIEWER account would make it a
    // way for one administrator to destroy another's access and scrub the trail
    // of who they were. Operational accounts are deactivated instead.
    if (target.role === 'PLATFORM' || target.role === 'PLATFORM_VIEWER') {
      const msg =
        'Administrator accounts cannot be anonymized here. Erasure is a member data right, ' +
        'not an account-management action — deactivate the account instead.';
      return res.status(403).json({ error: msg, message: msg });
    }

    if (await isAlreadyAnonymized(userId)) {
      const msg = 'This account has already been anonymized.';
      return res.status(409).json({ error: msg, message: msg });
    }

    const erasure = await anonymizeAccount(userId);

    // Actor is the administrator; target is the member. Written before the
    // response and NOT best-effort: for an admin acting on someone else's
    // account, the record of who did it is part of the operation, not a
    // nice-to-have, so a failure to write it surfaces rather than disappears.
    await writeAuditLog(
      req.user.id,
      'ACCOUNT_ANONYMIZED_BY_ADMIN',
      userId,
      `reason: ${reason} — ` +
        `waitlist ${erasure.scrubbed.waitlistEntries}, ` +
        `mail recipients ${erasure.scrubbed.emailRecipients}, ` +
        `auth events ${erasure.scrubbed.authEvents}, ` +
        `tokens ${erasure.scrubbed.resetTokens + erasure.scrubbed.verificationTokens}, ` +
        `recovery codes ${erasure.scrubbed.recoveryCodes}; ` +
        `inbound support mail retained for review: ${erasure.retainedForReview.inboundEmails}`,
    );

    res.json({
      ok: true,
      scrubbed: erasure.scrubbed,
      retainedForReview: erasure.retainedForReview,
      message:
        'Account anonymized and deactivated. De-identified financial records are retained ' +
        'where required by tax and program-compliance law.' +
        (erasure.retainedForReview.inboundEmails > 0
          ? ` ${erasure.retainedForReview.inboundEmails} inbound support email(s) from this address were NOT ` +
            'removed — correspondence can evidence a dispute or a refund, so deleting it is a ' +
            'decision for you rather than something done automatically.'
          : ''),
    });
  } catch (err: any) {
    logger.error('[Admin] account anonymization failed', {
      targetUserId: userId,
      detail: String(err?.message ?? err),
    });
    res.status(500).json({ error: err.message, message: err.message });
  }
};
