import { Decimal } from '@prisma/client/runtime/library';
import { prisma } from '../lib/prisma';
import { logger } from '../utils/logger';

/**
 * Settling referral bonuses.
 *
 * A ReferralBonusPayout row is an OBLIGATION: the nonprofit earned it when the
 * merchant they referred crossed a tier. Paying it is a separate, deliberate act
 * by a person, and it happens OUTSIDE this application -- Good Circles sends the
 * money from its own bank account and then records here that it did.
 *
 * Nothing in this file moves money. There is no transfer call, no card, no
 * balance. That is the whole design: the platform holding or routing funds on
 * anyone's behalf is what money-transmitter licensing governs, and it is why the
 * custodial wallet came out on 22 December 2026. A referral bonus is Good
 * Circles paying its own marketing cost from its own revenue, so the bank does
 * it and this table remembers it.
 *
 * No bank or routing numbers are stored. The payee's details live with the
 * nonprofit's own onboarding paperwork, not in this database.
 */

export type PayoutCoverage = {
  /** Platform fees earned from the referred merchant, all time. */
  platformFeesEarned: Decimal;
  /** Bonuses already PAID on this referral. */
  bonusesAlreadyPaid: Decimal;
  /** This bonus. */
  bonusAmount: Decimal;
  /** bonusesAlreadyPaid + bonusAmount. */
  cumulativeAfterPaying: Decimal;
  /** platformFeesEarned - cumulativeAfterPaying. Negative means a shortfall. */
  headroom: Decimal;
  /** True when the platform has earned enough from this merchant to cover it. */
  covered: boolean;
};

export class ReferralPayoutService {
  /**
   * What the platform has earned from the referred merchant, against what
   * paying this bonus would bring the total to.
   *
   * Only PAID bonuses count toward what has gone out. An OWED row has not cost
   * anything yet, so counting it here would make a queue of unpaid obligations
   * look like a shortfall and block the first legitimate payment.
   */
  static async coverageFor(payoutId: string): Promise<PayoutCoverage & { payout: any }> {
    const payout = await prisma.referralBonusPayout.findUnique({
      where: { id: payoutId },
      include: {
        tier: true,
        referral: {
          include: {
            merchant: true,
            referringNonprofit: { include: { user: true } },
            payouts: true,
          },
        },
      },
    });

    if (!payout) throw new Error('Referral bonus not found');

    const transactions = await prisma.transaction.findMany({
      where: { status: 'COMPLETED', merchantId: payout.referral.merchantId },
      select: { platformFee: true },
    });

    const platformFeesEarned = transactions.reduce(
      (sum, t) => sum.add(new Decimal(t.platformFee as any)),
      new Decimal(0),
    );

    const bonusesAlreadyPaid = payout.referral.payouts
      .filter((p: any) => p.status === 'PAID' && p.id !== payout.id)
      .reduce((sum: Decimal, p: any) => sum.add(new Decimal(p.amount)), new Decimal(0));

    const bonusAmount = new Decimal(payout.amount);
    const cumulativeAfterPaying = bonusesAlreadyPaid.add(bonusAmount);
    const headroom = platformFeesEarned.sub(cumulativeAfterPaying);

    return {
      payout,
      platformFeesEarned,
      bonusesAlreadyPaid,
      bonusAmount,
      cumulativeAfterPaying,
      headroom,
      covered: headroom.greaterThanOrEqualTo(0),
    };
  }

  /** Bonuses a nonprofit has earned and Good Circles has not yet paid. */
  static async listOwed() {
    const owed = await prisma.referralBonusPayout.findMany({
      where: { status: 'OWED' },
      include: {
        tier: true,
        referral: {
          include: {
            merchant: true,
            referringNonprofit: { include: { user: true } },
          },
        },
      },
      orderBy: { earnedAt: 'asc' },
    });

    return Promise.all(
      owed.map(async (p: any) => {
        const coverage = await this.coverageFor(p.id);
        return {
          id: p.id,
          amount: p.amount.toString(),
          earnedAt: p.earnedAt,
          tierName: p.tier.tierName,
          nonprofitFundingAtPayout: p.nonprofitFundingAtPayout.toString(),
          /**
           * Who to pay, by name. Not how to pay them: the EIN is encrypted at
           * rest and deliberately not read into admin queues, and no bank
           * details are held at all. The admin takes those from the
           * nonprofit's onboarding paperwork.
           */
          nonprofit: {
            id: p.referral.referringNonprofit.id,
            orgName: p.referral.referringNonprofit.orgName,
            contactEmail: p.referral.referringNonprofit.user?.email ?? null,
          },
          referredMerchant: {
            id: p.referral.merchant.id,
            businessName: p.referral.merchant.businessName,
          },
          coverage: {
            platformFeesEarned: coverage.platformFeesEarned.toString(),
            bonusesAlreadyPaid: coverage.bonusesAlreadyPaid.toString(),
            cumulativeAfterPaying: coverage.cumulativeAfterPaying.toString(),
            headroom: coverage.headroom.toString(),
            covered: coverage.covered,
          },
        };
      }),
    );
  }

  /**
   * Record a payment made from the Good Circles bank account.
   *
   * `expectedAmount` is the figure the admin saw on screen when they decided to
   * pay. If it no longer matches the row, the call is refused rather than
   * recording a payment against a different number than the one approved.
   *
   * The OWED -> PAID move is a conditional update, so two admins clicking at
   * once cannot both record a payment: the second matches no OWED row.
   */
  static async markPaid(opts: {
    payoutId: string;
    adminUserId: string;
    method: 'ACH' | 'CHECK' | 'WIRE' | 'OTHER';
    reference: string;
    paidAt?: Date;
    overrideReason?: string;
    expectedAmount?: string;
  }) {
    const coverage = await this.coverageFor(opts.payoutId);
    const { payout } = coverage;

    if (payout.status !== 'OWED') {
      return {
        ok: false as const,
        code: 'ALREADY_SETTLED' as const,
        message: `This bonus is already marked ${payout.status}.`,
      };
    }

    if (opts.expectedAmount && !new Decimal(opts.expectedAmount).equals(new Decimal(payout.amount))) {
      return {
        ok: false as const,
        code: 'AMOUNT_CHANGED' as const,
        message: `The amount changed since you opened this: it is now ${payout.amount.toString()}.`,
      };
    }

    if (!coverage.covered && !opts.overrideReason?.trim()) {
      return {
        ok: false as const,
        code: 'NOT_COVERED' as const,
        message:
          `Platform fees from this merchant are ${coverage.platformFeesEarned.toString()}, ` +
          `and paying this would bring bonuses to ${coverage.cumulativeAfterPaying.toString()} ` +
          `-- a shortfall of ${coverage.headroom.abs().toString()}. ` +
          'Give a reason to pay it anyway.',
        coverage: {
          platformFeesEarned: coverage.platformFeesEarned.toString(),
          cumulativeAfterPaying: coverage.cumulativeAfterPaying.toString(),
          shortfall: coverage.headroom.abs().toString(),
        },
      };
    }

    const updated = await prisma.referralBonusPayout.updateMany({
      where: { id: opts.payoutId, status: 'OWED' },
      data: {
        status: 'PAID',
        paidAt: opts.paidAt ?? new Date(),
        paymentMethod: opts.method,
        paymentReference: opts.reference.trim(),
        paidByUserId: opts.adminUserId,
        platformFeesAtPayout: coverage.platformFeesEarned,
        overrideReason: coverage.covered ? null : opts.overrideReason!.trim(),
      },
    });

    if (updated.count === 0) {
      return {
        ok: false as const,
        code: 'ALREADY_SETTLED' as const,
        message: 'Another administrator recorded this payment a moment ago.',
      };
    }

    logger.info('[ReferralPayout] bonus recorded as paid from the Good Circles bank account', {
      payoutId: opts.payoutId,
      amount: payout.amount.toString(),
      nonprofitId: payout.referral.referringNonprofitId,
      method: opts.method,
      covered: coverage.covered,
      paidBy: opts.adminUserId,
    });

    return {
      ok: true as const,
      amount: payout.amount.toString(),
      nonprofitOrgName: payout.referral.referringNonprofit.orgName,
      covered: coverage.covered,
      platformFeesAtPayout: coverage.platformFeesEarned.toString(),
    };
  }
}
