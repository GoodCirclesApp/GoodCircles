import { Decimal } from '@prisma/client/runtime/library';
import { prisma } from '../lib/prisma';
import { getStripe } from './stripeService';
import { logger } from '../utils/logger';
import { FeatureFlagService } from './featureFlagService';
import { addDaysTo, localDay, localInstant, weekdayOf } from '../utils/localTime';

/**
 * Connect payout orchestration — Blocker #1, the money-OUT path.
 *
 * Until now the platform charged the neighbor and the funds stopped there. The
 * charge lands on the PLATFORM account with a transfer_group; nothing ever sent
 * the merchant or the nonprofit their share. The ledger said the money had been
 * distributed and it had not.
 *
 * Shape: separate charges and transfers. One charge on the platform, then one
 * transfer per payee. The platform keeps its own share plus the dual-pricing
 * uplift, which the processor then takes.
 *
 * THE RULE THAT SHAPES EVERYTHING HERE: the two legs fail independently, and an
 * over-payment is not recoverable by apologising. So each leg has its own
 * Stripe idempotency key and its own recorded transfer id, written the instant
 * it succeeds. A retry re-sends only the leg that has no id. There is no code
 * path that can send a leg twice.
 */

export type TransferOutcome = {
  transactionId: string;
  /**
   * SCHEDULED means the nonprofit has been paid and the merchant's share is
   * deliberately waiting out the return window. It is a healthy state, NOT a
   * half-finished one -- which is exactly why it is not PARTIAL. PARTIAL raises
   * a critical alert for a real outstanding obligation, and routing every
   * ordinary sale through that would bury the genuine ones.
   */
  status: 'COMPLETE' | 'SCHEDULED' | 'PARTIAL' | 'FAILED' | 'SKIPPED';
  merchantTransferId: string | null;
  nonprofitTransferId: string | null;
  /** When the merchant leg is held, the moment it becomes due. */
  merchantTransferDueAt?: Date | null;
  /** Why nothing was sent, when status is SKIPPED. */
  skippedReason?: string;
  errors: Array<{ leg: 'merchant' | 'nonprofit'; message: string }>;
};

/**
 * How long the merchant's share stays in the PLATFORM balance before being
 * transferred -- the return window, in calendar days.
 *
 * This replaces the Stripe payout hold, which is proven not to work for this
 * flow. A fully onboarded test merchant configured with delay_days = 7 received
 * a transfer whose balance transaction came back available_on the SAME DAY it
 * was created. Stripe's delay_days governs direct and on_behalf_of charges;
 * separate charges and transfers, which is what Good Circles uses, are outside
 * it. The money was spendable immediately and the clawback risk was never
 * actually reduced.
 *
 * Holding the TRANSFER rather than the payout removes the failure mode instead
 * of mitigating it: a refund inside the window has nothing to reverse, because
 * nothing has left the platform.
 */
export const MERCHANT_TRANSFER_HOLD_DAYS = Number(
  process.env.MERCHANT_TRANSFER_HOLD_DAYS ?? process.env.MERCHANT_PAYOUT_DELAY_DAYS ?? 7,
);

/**
 * The 7 + 7 rolling pay cycle.
 *
 * It belongs to the merchant, not to the calendar: day 1 is the day of their
 * first paid sale. Their first payment goes out 14 days after that and covers
 * days 1 to 7. Every 7 days from then on, another payment covers the 7 days
 * after the last. So a sale waits 8 to 14 days, and about a week of earnings
 * always stays here.
 *
 * That lag is the point. A refund after the money has gone is netted off the
 * next payout through `owedToPlatform` instead of being pulled back out of the
 * merchant's bank.
 *
 * It used to run Monday to Sunday for everyone, so a merchant whose first sale
 * fell on a Friday got their first payment after 10 days instead of 14.
 *
 * Residual exposure, deliberately accepted: a merchant whose sales stop right
 * after a payout has no next payout to net against.
 */
export const PAYOUT_PERIOD_DAYS = 7;

/** Set false to go back to a flat MERCHANT_TRANSFER_HOLD_DAYS hold per sale. */
export const PAYOUT_CYCLES_ENABLED =
  (process.env.PAYOUT_CYCLES_ENABLED ?? 'true').toLowerCase() !== 'false';

/**
 * When a sale becomes payable: the start of a local day, so the comparison the
 * sweep makes (`dueAt <= now`) needs no end-of-day fudging.
 */
export const merchantPayoutDueAt = (saleAt: Date, firstSaleAt: Date): Date => {
  if (!PAYOUT_CYCLES_ENABLED) {
    return new Date(saleAt.getTime() + MERCHANT_TRANSFER_HOLD_DAYS * 86400_000);
  }
  const first = localDay(firstSaleAt);
  const dayNumber = Math.max(0, Math.round((Date.parse(localDay(saleAt)) - Date.parse(first)) / 86400_000));
  const period = Math.floor(dayNumber / PAYOUT_PERIOD_DAYS);
  return localInstant(addDaysTo(first, (period + 2) * PAYOUT_PERIOD_DAYS), '00:00');
};

/**
 * Day 1 of a merchant's pay cycle. A refunded first sale still counts, or one
 * refund would move every later payday.
 */
async function firstPaidSaleAt(merchantId: string, fallback: Date): Promise<Date> {
  const first = await prisma.transaction.findFirst({
    where: {
      merchantId, status: { in: ['COMPLETED', 'REFUNDED'] }, completedAt: { not: null },
      OR: [{ stripePaymentIntentId: { not: null } }, { stripeChargeId: { not: null } }, { appliedCredits: { gt: 0 } }],
    },
    orderBy: { completedAt: 'asc' },
    select: { completedAt: true },
  });
  const at = first?.completedAt;
  return at && at < fallback ? at : fallback;
}

/**
 * Recorded in place of a transfer id when a merchant's whole share went to a
 * debt from an earlier refund. Nothing was sent, so there is nothing to reverse.
 */
export const WITHHELD_PREFIX = 'withheld_';

const toCents = (d: Decimal | number | string): number =>
  Math.round(new Decimal(d as any).toNumber() * 100);

/**
 * Pay out one settled transaction.
 *
 * Safe to call repeatedly: already-sent legs are skipped by recorded id, and
 * the Stripe idempotency key is a second line of defence if a crash happened
 * between the API call succeeding and the id being written.
 */
export async function payoutTransaction(transactionId: string): Promise<TransferOutcome> {
  const out: TransferOutcome = {
    transactionId,
    status: 'FAILED',
    merchantTransferId: null,
    nonprofitTransferId: null,
    errors: [],
  };

  const tx = await prisma.transaction.findUnique({
    where: { id: transactionId },
    include: {
      merchant: { select: { id: true, stripeAccountId: true } },
      nonprofit: { select: { id: true, stripeAccountId: true } },
    },
  });

  if (!tx) {
    out.status = 'SKIPPED';
    out.skippedReason = 'transaction not found';
    return out;
  }

  out.merchantTransferId = tx.merchantTransferId ?? null;
  out.nonprofitTransferId = tx.nonprofitTransferId ?? null;

  // Only a settled sale pays out. A PENDING row has not been paid for, and an
  // abandoned checkout must never move money.
  // A refunded sale still owes the nonprofit: the buyer's refund left that part
  // out, so keeping it would mean the platform pocketed a donation.
  const refunded = tx.status === 'REFUNDED';
  if (tx.status !== 'COMPLETED' && !refunded) {
    out.status = 'SKIPPED';
    out.skippedReason = `transaction is ${tx.status}, not COMPLETED`;
    return out;
  }

  // Wallet settlement moves internal balance and involves no Connect transfer.
  if (tx.paymentMethod === 'INTERNAL') {
    out.status = 'SKIPPED';
    out.skippedReason = 'internal wallet settlement does not use Connect transfers';
    return out;
  }

  if (tx.merchantTransferId && tx.nonprofitTransferId) {
    out.status = 'COMPLETE';
    return out;
  }

  // No card payment on record means no money came in for this sale: an old cash
  // or test order. Paying it out would spend somebody else's money. Credits are
  // the one exception, because the platform funds those itself.
  if (!tx.stripePaymentIntentId && !tx.stripeChargeId && !(Number(tx.appliedCredits ?? 0) > 0)) {
    out.status = 'SKIPPED';
    out.skippedReason = 'no card payment was collected for this sale';
    return out;
  }

  const merchantAccount = tx.merchant?.stripeAccountId;
  const nonprofitAccount = tx.nonprofit?.stripeAccountId;
  if (!merchantAccount || !nonprofitAccount) {
    out.status = 'SKIPPED';
    out.skippedReason = 'a payee has no Stripe account; cannot transfer';
    // Moves it to the back of the queue, so one unpayable sale cannot hold up others.
    await prisma.transaction.update({ where: { id: tx.id }, data: { transferAttemptedAt: new Date() } });
    return out;
  }

  const merchantCents = refunded ? 0 : toCents(tx.merchantNet);
  const nonprofitCents = toCents(tx.nonprofitShare);

  // Credits are platform-funded: the neighbor paid the obligation MINUS credits,
  // but the merchant and nonprofit are owed their full share regardless. So when
  // credits were applied the platform pays out more than it collected on this
  // sale, out of its own float. That is the intended economics of a closed-loop
  // credit, not an error -- but it is a cash-flow fact worth seeing, because at
  // volume it is the platform's working capital.
  // Sales tax and the card uplift are both inside amountCharged and neither is
  // available to pay anyone: the tax is owed to Mississippi and the uplift is
  // already spent on the processor. Comparing payouts against the gross charge
  // would quietly loosen this guard the moment tax collection switched on --
  // a 7% cushion that looks like headroom and is actually the state's money.
  const grossChargedCents = tx.amountCharged ? toCents(tx.amountCharged) : toCents(tx.neighborPays ?? 0);
  const taxCents = toCents(tx.taxCollected ?? 0);
  const upliftCents = tx.amountCharged
    ? Math.max(0, grossChargedCents - toCents(tx.neighborPays ?? 0) - taxCents)
    : 0;
  const collectedCents = grossChargedCents - taxCents - upliftCents;

  if (merchantCents + nonprofitCents > collectedCents) {
    logger.info('[Transfer] payout exceeds amount collected (platform-funded credits)', {
      transactionId,
      collectedCents,
      grossChargedCents,
      taxCents,
      upliftCents,
      payoutCents: merchantCents + nonprofitCents,
      appliedCredits: String(tx.appliedCredits ?? 0),
    });
  }

  const stripe = getStripe();
  const transferGroup = tx.id;

  // Draw on THIS charge, not on the general balance. Stripe holds new card money
  // for a couple of days, so an ordinary transfer straight after a sale is
  // refused for lack of available funds; tied to its charge it goes through and
  // simply becomes available when the charge does. Not possible when payouts
  // exceed the charge (platform-funded credits), so those use the balance.
  let sourceCharge: string | null = tx.stripeChargeId ?? null;
  if (!sourceCharge && tx.stripePaymentIntentId) {
    try {
      const pi: any = await stripe.paymentIntents.retrieve(tx.stripePaymentIntentId);
      sourceCharge = typeof pi?.latest_charge === 'string' ? pi.latest_charge : pi?.latest_charge?.id ?? null;
    } catch (err: any) {
      logger.warn('[Transfer] could not look up the charge; using the platform balance', { transactionId: tx.id, message: err?.message });
    }
  }
  const fromCharge = sourceCharge && merchantCents + nonprofitCents <= grossChargedCents
    ? { source_transaction: sourceCharge }
    : {};

  await prisma.transaction.update({
    where: { id: tx.id },
    data: { transferAttemptedAt: new Date() },
  });

  // ── Leg 1: merchant ──────────────────────────────────────────────────────
  //
  // Net off anything this merchant owes the platform from a refund that could
  // not be clawed back from their Stripe balance. This is Stripe's own
  // prescribed remedy -- reconcile "by reducing subsequent transfer amounts or
  // by reversing transfers" -- and without it a failed reversal was a permanent
  // loss recorded in a log.
  //
  // Recovery is capped at this transfer, never more: a merchant's payout can be
  // reduced to zero but is never negative, and whatever is left stays owed
  // against the transfer after it. A single bad return does not take a
  // merchant's whole next month.
  // ── Is the merchant's share due yet? ─────────────────────────────────────
  //
  // Set once, from the sale, so that retries and restarts cannot keep pushing
  // the date outwards and strand a merchant's money. A transaction that already
  // has a transfer id is past all of this.
  let merchantDueAt = tx.merchantTransferDueAt ?? null;
  if (!tx.merchantTransferId && merchantCents > 0 && !merchantDueAt) {
    const paidAt = tx.completedAt ?? tx.createdAt ?? new Date();
    merchantDueAt = merchantPayoutDueAt(paidAt, tx.merchantId ? await firstPaidSaleAt(tx.merchantId, paidAt) : paidAt);
    await prisma.transaction.update({
      where: { id: tx.id },
      data: { merchantTransferDueAt: merchantDueAt },
    });
  }
  const merchantHeld = !!merchantDueAt && merchantDueAt.getTime() > Date.now();
  out.merchantTransferDueAt = merchantDueAt;

  let merchantPayoutCents = merchantCents;
  let recoveredCents = 0;
  if (!merchantHeld && tx.merchantId && merchantCents > 0) {
    try {
      const m = await prisma.merchant.findUnique({
        where: { id: tx.merchantId },
        select: { owedToPlatform: true },
      });
      const owedCents = toCents(m?.owedToPlatform ?? 0);
      if (owedCents > 0) {
        recoveredCents = Math.min(owedCents, merchantCents);
        merchantPayoutCents = merchantCents - recoveredCents;
        logger.warn('[Transfer] reducing a merchant payout to recover a refund shortfall', {
          transactionId: tx.id,
          merchantId: tx.merchantId,
          owed: (owedCents / 100).toFixed(2),
          recovering: (recoveredCents / 100).toFixed(2),
          payingOut: (merchantPayoutCents / 100).toFixed(2),
        });
      }
    } catch (err: any) {
      // Reading the debt failed. Pay the merchant in full rather than hold their
      // money on a number we could not read; the debt stays recorded.
      logger.error('[Transfer] could not read merchant debt; paying in full', {
        transactionId: tx.id, merchantId: tx.merchantId, message: err?.message,
      });
    }
  }

  // A transfer of zero is not a transfer. When the whole payout went to the
  // debt, record the recovery and skip the Stripe call rather than sending it an
  // amount of 0, which it rejects.
  if (merchantHeld) {
    // Held on purpose. The money stays in the platform balance, where a refund
    // can simply not send it rather than having to chase it back.
    logger.info('[Transfer] merchant share held until the return window closes', {
      transactionId: tx.id,
      dueAt: merchantDueAt?.toISOString(),
      amount: (merchantCents / 100).toFixed(2),
    });
  } else if (recoveredCents > 0 && merchantPayoutCents === 0 && !tx.merchantTransferId) {
    try {
      // Mark the sale as dealt with in the same step that reduces the debt.
      // Unmarked, the next run found it unpaid and withheld it again, writing
      // off more debt each time against one sale.
      const marker = `${WITHHELD_PREFIX}${tx.id}`;
      await prisma.$transaction(async (db) => {
        const claimed = await db.transaction.updateMany({
          where: { id: tx.id, merchantTransferId: null },
          data: { merchantTransferId: marker },
        });
        if (claimed.count === 0) return;
        await db.merchant.update({
          where: { id: tx.merchantId as string },
          data: { owedToPlatform: { decrement: recoveredCents / 100 } },
        });
      });
      out.merchantTransferId = marker;
      logger.warn('[Transfer] payout withheld in full against an earlier refund', {
        transactionId: tx.id, merchantId: tx.merchantId, withheld: (recoveredCents / 100).toFixed(2),
      });
    } catch (err: any) {
      logger.error('[Transfer] debt decrement failed after withholding a payout', {
        transactionId: tx.id, message: err?.message,
      });
    }
  } else if (!merchantHeld && !tx.merchantTransferId && merchantPayoutCents > 0) {
    try {
      const transfer = await stripe.transfers.create(
        {
          amount: merchantPayoutCents,
          currency: 'usd',
          destination: merchantAccount,
          transfer_group: transferGroup,
          ...fromCharge,
          metadata: {
            transactionId: tx.id,
            leg: 'merchant',
            // So the reduction is explicable from the Stripe side alone, without
            // reading this database.
            ...(recoveredCents > 0
              ? { shortfallRecovered: (recoveredCents / 100).toFixed(2) }
              : {}),
          },
        },
        // Derived from the transaction id and the leg, so it is stable across
        // retries and process restarts. Stripe returns the ORIGINAL transfer
        // for a repeated key rather than creating a second one.
        { idempotencyKey: `gc_transfer_${tx.id}_merchant` }
      );
      out.merchantTransferId = transfer.id;
      // Written immediately and on its own, so a failure on the next leg cannot
      // lose the record of this one.
      await prisma.transaction.update({
        where: { id: tx.id },
        data: { merchantTransferId: transfer.id },
      });

      // Only clear the debt once the reduced transfer has actually gone through.
      // Clearing it before would forgive a debt on a transfer that then failed.
      if (recoveredCents > 0) {
        await prisma.merchant.update({
          where: { id: tx.merchantId as string },
          data: { owedToPlatform: { decrement: recoveredCents / 100 } },
        });
      }
    } catch (err: any) {
      out.errors.push({ leg: 'merchant', message: err?.message ?? String(err) });
    }
  }

  // ── Leg 2: nonprofit ─────────────────────────────────────────────────────
  if (!tx.nonprofitTransferId && nonprofitCents > 0) {
    try {
      const transfer = await stripe.transfers.create(
        {
          amount: nonprofitCents,
          currency: 'usd',
          destination: nonprofitAccount,
          transfer_group: transferGroup,
          ...fromCharge,
          metadata: { transactionId: tx.id, leg: 'nonprofit' },
        },
        { idempotencyKey: `gc_transfer_${tx.id}_nonprofit` }
      );
      out.nonprofitTransferId = transfer.id;
      await prisma.transaction.update({
        where: { id: tx.id },
        data: { nonprofitTransferId: transfer.id },
      });
    } catch (err: any) {
      out.errors.push({ leg: 'nonprofit', message: err?.message ?? String(err) });
    }
  }

  const merchantDone = !!out.merchantTransferId || merchantCents === 0;
  const nonprofitDone = !!out.nonprofitTransferId || nonprofitCents === 0;

  if (merchantHeld && nonprofitDone && !out.errors.length) {
    // Everything that was due has been sent. The rest is waiting by design.
    out.status = 'SCHEDULED';
  } else if (merchantDone && nonprofitDone) out.status = 'COMPLETE';
  else if (out.merchantTransferId || out.nonprofitTransferId) out.status = 'PARTIAL';
  else out.status = 'FAILED';

  await prisma.transaction.update({
    where: { id: tx.id },
    data: {
      transferStatus: out.status,
      transferError: out.errors.length ? JSON.stringify(out.errors) : null,
    },
  });

  if (out.status === 'PARTIAL') {
    // One payee has their money and the other does not. This cannot be left to
    // a retry loop to notice: it is a real, outstanding obligation.
    const alertErr: any = new Error(
      `Transfer PARTIAL for transaction ${tx.id}: one payee was paid and the other was not.`
    );
    alertErr.critical = 'TRANSFER_FAILURE';
    alertErr.criticalDetail = { ...out };
    logger.error('[Transfer] PARTIAL payout — manual reconciliation required', {
      transactionId: tx.id,
      merchantTransferId: out.merchantTransferId,
      nonprofitTransferId: out.nonprofitTransferId,
      errors: out.errors,
    });
    throw alertErr;
  }

  if (out.status === 'SCHEDULED') {
    logger.info('[Transfer] nonprofit paid; merchant share scheduled', {
      transactionId: tx.id,
      nonprofitTransferId: out.nonprofitTransferId,
      merchantDueAt: merchantDueAt?.toISOString(),
    });
  } else if (out.status === 'FAILED') {
    logger.error('[Transfer] payout failed; nothing was sent', {
      transactionId: tx.id,
      errors: out.errors,
    });
  } else {
    logger.info('[Transfer] payout complete', {
      transactionId: tx.id,
      merchantTransferId: out.merchantTransferId,
      nonprofitTransferId: out.nonprofitTransferId,
      merchantCents,
      nonprofitCents,
    });
  }

  return out;
}

/**
 * Sweep settled transactions that have not been fully paid out.
 *
 * Deliberately ordered oldest-first: the longest-outstanding obligation is the
 * one most worth clearing. Each is attempted independently so one bad payee
 * cannot block the rest.
 */
export async function payoutPending(limit = 50): Promise<TransferOutcome[]> {
  const candidates = await prisma.transaction.findMany({
    where: {
      status: { in: ['COMPLETED', 'REFUNDED'] },
      paymentMethod: { not: 'INTERNAL' },
      // A share of zero never gets a transfer id. Finished is finished. Never
      // tried is spelled out: in SQL an empty status is not "not COMPLETE".
      AND: [
        { OR: [{ transferStatus: null }, { transferStatus: { not: 'COMPLETE' } }] },
        // Only sales a card actually paid for (or platform credits covered).
        { OR: [{ stripePaymentIntentId: { not: null } }, { stripeChargeId: { not: null } }, { appliedCredits: { gt: 0 } }] },
      ],
      OR: [
        // A merchant leg is a candidate only once its hold has expired. Without
        // this the sweep would re-read every held sale on every run and log a
        // hold notice each time.
        {
          merchantTransferId: null,
          OR: [
            { merchantTransferDueAt: null },
            { merchantTransferDueAt: { lte: new Date() } },
          ],
        },
        { nonprofitTransferId: null },
      ],
    },
    // Least recently tried first, so a stuck one cannot block the rest.
    orderBy: [{ transferAttemptedAt: { sort: 'asc', nulls: 'first' } }, { createdAt: 'asc' }],
    take: limit,
    select: { id: true },
  });

  const results: TransferOutcome[] = [];
  for (const c of candidates) {
    try {
      results.push(await payoutTransaction(c.id));
    } catch (err: any) {
      results.push({
        transactionId: c.id,
        status: 'PARTIAL',
        merchantTransferId: err?.criticalDetail?.merchantTransferId ?? null,
        nonprofitTransferId: err?.criticalDetail?.nonprofitTransferId ?? null,
        errors: err?.criticalDetail?.errors ?? [{ leg: 'merchant', message: String(err?.message ?? err) }],
      });
    }
  }
  return results;
}

let sweeping = false;

/**
 * Pay everyone who is due. Called on a timer by server.ts.
 *
 * Until 31 December 2026 nothing called payoutPending at all, so the weekly
 * merchant payout never happened and a nonprofit payment that failed once was
 * never tried again.
 */
export async function runPayoutSweep(): Promise<{ attempted: number; sent: number; failed: number }> {
  const none = { attempted: 0, sent: 0, failed: 0 };
  if (sweeping || !FeatureFlagService.isEnabled('enable_connect_payouts')) return none;
  sweeping = true;
  try {
    const results = await payoutPending(200);
    return {
      attempted: results.length,
      sent: results.filter(r => r.status === 'COMPLETE').length,
      failed: results.filter(r => r.status === 'FAILED' || r.status === 'PARTIAL').length,
    };
  } finally {
    sweeping = false;
  }
}
