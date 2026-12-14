
import { Response } from 'express';
import { RefundService } from '../services/refundService';
import { logger } from '../utils/logger';
import { IrsVerificationService } from '../services/irsVerificationService';
import { prisma } from '../lib/prisma';
import { AuthRequest } from '../middleware/authMiddleware';
import { PriceSentinelService } from '../services/priceSentinelService';
import { FeatureFlagService, FeatureFlags } from '../services/featureFlagService';
import { ErrorLogService } from '../services/errorLogService';
import { LocalDollarGraphService } from '../services/localDollarGraphService';
import bcrypt from 'bcryptjs';
import { z } from 'zod';

async function writeAuditLog(adminId: string, action: string, targetId?: string, detail?: string) {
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
    const walletPaidCount = await prisma.transaction.count({ where: { status: 'COMPLETED', paymentMethod: 'INTERNAL' } });
    const internalBankingAdoption = totalCount > 0 ? walletPaidCount / totalCount : 0;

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
      internalBankingAdoption,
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
      orderBy: { createdAt: 'desc' }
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
      data: { isActive }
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
    res.json(transactions);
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
    const [feeAgg, totalCount, walletCount, walletBalanceAgg] = await Promise.all([
      prisma.transaction.aggregate({ where: { status: 'COMPLETED' }, _sum: { platformFee: true, grossAmount: true } }),
      prisma.transaction.count({ where: { status: 'COMPLETED' } }),
      prisma.transaction.count({ where: { status: 'COMPLETED', paymentMethod: 'INTERNAL' } }),
      prisma.wallet.aggregate({ _sum: { balance: true } }),
    ]);

    const platformFeeRevenue = Number(feeAgg._sum.platformFee ?? 0);
    const totalVolume = Number(feeAgg._sum.grossAmount ?? 0);
    const cardCount = totalCount - walletCount;
    const internalPct = totalCount > 0 ? Math.round((walletCount / totalCount) * 100) : 0;
    // Stripe card fee saved per wallet transaction ≈ 2.9% + $0.30; estimate savings
    const avgTxSize = totalCount > 0 ? totalVolume / totalCount : 0;
    const nettingSavings = walletCount * (avgTxSize * 0.029 + 0.30);

    res.json({
      platformFeeRevenue,
      processingFeePassThrough: cardCount * (avgTxSize * 0.029 + 0.30),
      paymentSplit: { internal: internalPct, card: 100 - internalPct },
      aggregateWalletBalance: Number(walletBalanceAgg._sum.balance ?? 0),
      nettingSavings: Math.round(nettingSavings * 100) / 100,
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

export const zeroWallets = async (req: AuthRequest, res: Response) => {
  if (!req.user || req.user.role !== 'PLATFORM') {
    return res.status(403).json({ error: 'Unauthorized' });
  }
  // Requires an explicit acknowledgement in the body so this cannot be fired by
  // a stray GET-turned-POST or a mis-click in a console.
  if (req.body?.confirm !== 'ZERO_ALL_WALLETS') {
    return res.status(400).json({
      error: 'CONFIRMATION_REQUIRED',
      message: 'Send { "confirm": "ZERO_ALL_WALLETS" } to proceed.',
    });
  }
  try {
    const result = await prisma.$transaction(async (tx) => {
      const prior = await tx.wallet.findMany({ select: { id: true, balance: true } });
      const nonZero = prior.filter(w => Number(w.balance) !== 0);
      const removed = nonZero.reduce((a, w) => a + Number(w.balance), 0);

      await tx.wallet.updateMany({ data: { balance: 0 } });

      // Recorded as DEBITs so the ledger still reconciles against the balances
      // it describes, rather than the balance simply changing with no history.
      for (const w of nonZero) {
        await tx.ledgerEntry.create({
          data: {
            walletId: w.id,
            entryType: 'DEBIT',
            amount: w.balance,
            balanceAfter: 0,
            description: 'Pre-launch cleanup: balance had no funding source (beta auto-credit residue)',
          },
        });
      }
      return { walletsZeroed: nonZero.length, balanceRemoved: removed, walletsTotal: prior.length };
    });

    console.log(`[Admin] wallets zeroed by ${req.user.id}:`, result);
    res.json({ success: true, ...result });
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

    // Last wallet top-up completion (proxy for payment processing health)
    const lastTopUp = await prisma.walletTopUp.findFirst({
      where: { status: 'SUCCEEDED' },
      orderBy: { completedAt: 'desc' },
      select: { completedAt: true },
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
      {
        name: 'Wallet Reconciliation',
        status: lastTopUp ? 'SUCCESS' : 'PENDING',
        lastRun: lastTopUp?.completedAt ?? null,
      },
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
    data: {
      isVerified: false,          // revokes trading if they had been approved
      verificationStatus: 'DECLINED',
      reviewedAt: new Date(),
      reviewNote: note.slice(0, 1000),
    },
  });

  logger.warn('[Admin] merchant declined — cannot list publicly or accept payment', {
    merchantId,
    businessName: updated.businessName,
    wasApproved: merchant.isVerified,
    by: req.user.id,
  });

  res.json({
    success: true,
    merchant: updated,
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

  res.json({
    pending: pending.map((m) => ({
      ...m,
      // Deliberately reported as a boolean, not a value: a tax identifier is
      // encrypted at rest and has no business being read to decide a queue item.
      hasTaxId: undefined,
      waitingDays: Math.floor((Date.now() - m.createdAt.getTime()) / 86_400_000),
      listingsPrepared: m._count.listings,
      stripeConnected: !!m.stripeAccountId,
    })),
    reviewGuidance: [
      'Confirm the business exists and the applicant is connected to it.',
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
    return res.json({ success: true, alreadyApproved: true, merchant });
  }

  const updated = await prisma.merchant.update({
    where: { id: merchantId },
    data: {
      isVerified: true,
      verificationStatus: 'APPROVED',
      reviewedAt: new Date(),
      reviewNote: typeof req.body?.note === 'string' ? req.body.note.slice(0, 1000) : null,
      onboardedAt: merchant.onboardedAt ?? new Date(),
    },
  });

  logger.warn('[Admin] merchant approved — may now list publicly and accept payment', {
    merchantId,
    businessName: updated.businessName,
    by: req.user.id,
  });

  res.json({ success: true, merchant: updated });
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
  });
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
    email: z.string().email().optional(),
    role: z.enum(['NEIGHBOR', 'MERCHANT', 'NONPROFIT', 'PLATFORM', 'PLATFORM_VIEWER', 'CDFI']).optional(),
    isActive: z.boolean().optional(),
  });
  try {
    const data = schema.parse(req.body);
    const before = await prisma.user.findUnique({ where: { id: userId }, select: { email: true, role: true, isActive: true } });
    const user = await prisma.user.update({ where: { id: userId }, data });
    await writeAuditLog(req.user.id, 'EDIT_USER', userId, JSON.stringify({ before, after: data }));
    res.json(user);
  } catch (err: any) {
    if (err instanceof z.ZodError) return res.status(400).json({ error: err.issues });
    res.status(500).json({ error: err.message });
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
    await prisma.user.update({ where: { id: req.user.id }, data: { passwordHash: hash } });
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
    await prisma.user.update({ where: { id: userId }, data: { passwordHash: hash } });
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
    res.json({ success: true, credit });
  } catch (err: any) {
    if (err instanceof z.ZodError) return res.status(400).json({ error: err.issues });
    res.status(500).json({ error: err.message });
  }
};

// ── Balance adjustment ───────────────────────────────────────────────────────

export const adjustWalletBalance = async (req: AuthRequest, res: Response) => {
  if (!req.user || req.user.role !== 'PLATFORM') return res.status(403).json({ error: 'Unauthorized' });
  const userId = req.params.userId as string;
  const schema = z.object({
    amount: z.number(),
    reason: z.string().min(3),
    entryType: z.enum(['CREDIT', 'DEBIT']),
  });
  try {
    const { amount, reason, entryType } = schema.parse(req.body);
    const wallet = await prisma.wallet.findUnique({ where: { userId } });
    if (!wallet) return res.status(404).json({ error: 'Wallet not found' });

    const delta = entryType === 'CREDIT' ? Math.abs(amount) : -Math.abs(amount);
    const newBalance = Number(wallet.balance) + delta;
    if (newBalance < 0) return res.status(400).json({ error: 'Adjustment would result in negative balance' });

    await prisma.wallet.update({ where: { userId }, data: { balance: newBalance } });
    await prisma.ledgerEntry.create({
      data: {
        walletId: wallet.id,
        entryType,
        amount: Math.abs(amount),
        balanceAfter: newBalance,
        description: `Admin adjustment: ${reason}`,
      },
    });
    await writeAuditLog(req.user.id, 'ADJUST_BALANCE', userId, JSON.stringify({ entryType, amount, reason, newBalance }));
    res.json({ success: true, newBalance });
  } catch (err: any) {
    if (err instanceof z.ZodError) return res.status(400).json({ error: err.issues });
    res.status(500).json({ error: err.message });
  }
};

// ── Demo reset (expose existing betaController logic) ────────────────────────
// Imports resetBetaTransactions from betaController and re-exports under admin route
import { resetBetaTransactions } from './betaController';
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
