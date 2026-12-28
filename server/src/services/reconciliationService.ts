import { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { getStripe } from './stripeService';
import { logger } from '../utils/logger';

const D = (v: Prisma.Decimal.Value = 0) => new Prisma.Decimal(v);
const ZERO = D(0);

/**
 * Reconciliation: deciding which part of the Stripe balance belongs to whom.
 *
 * The platform balance is not Good Circles' money. Under separate charges and
 * transfers the whole of every card sale lands there, and only a sliver of it is
 * revenue. The rest is owed: to Mississippi, to merchants waiting out their
 * return window, and back to Stripe for the cost of taking the card.
 *
 * Paying yourself out of that balance without splitting it first is how a
 * marketplace spends its sales-tax liability by accident.
 */

export type Bucket = {
  key: string;
  label: string;
  amount: Prisma.Decimal;
  /** Whose money this is, in one line, for someone who is not an accountant. */
  meaning: string;
  /** Where it should end up in Relay. */
  destination: string;
};

export type PendingReconciliation = {
  periodStart: Date | null;
  periodEnd: Date;
  transactionCount: number;
  grossCollected: Prisma.Decimal;
  buckets: Bucket[];
  /** Buckets minus gross. Non-zero means something does not add up. */
  unallocated: Prisma.Decimal;
  /** Merchant money that has already left the balance this period. */
  merchantPaid: Prisma.Decimal;
  /** Nonprofit money that has already left the balance this period. */
  nonprofitPaid: Prisma.Decimal;
  /** What Stripe actually charged us in fees, where recorded. */
  processorFeeActual: Prisma.Decimal;
  stripeAvailable: Prisma.Decimal | null;
  stripePending: Prisma.Decimal | null;
  /**
   * Stripe's balance minus what we believe is still owed out of it. Negative
   * means the balance cannot cover the obligations recorded against it, which
   * is the single most important number on the page.
   */
  stripeSurplus: Prisma.Decimal | null;
  stripeError: string | null;
  lastClosedAt: Date | null;
};

/** Where the last reconcile stopped. Everything after this is unreconciled. */
export const lastClosedPeriod = async () =>
  prisma.reconciliationPeriod.findFirst({ orderBy: { periodEnd: 'desc' } });

/**
 * Work out what is sitting unreconciled right now.
 *
 * Only CARD sales are counted. Cash never touches the Stripe balance, so
 * including it would inflate every bucket against money that was never there.
 * Cash sales still owe sales tax, but that is a separate obligation settled
 * outside this balance, and conflating the two is how the tax figure stops
 * matching what you can actually transfer.
 */
export const computePending = async (asOf: Date = new Date()): Promise<PendingReconciliation> => {
  const last = await lastClosedPeriod();
  const periodStart = last?.periodEnd ?? null;

  const rows = await prisma.transaction.findMany({
    where: {
      status: 'COMPLETED',
      paymentMethod: { not: 'CASH' },
      completedAt: {
        ...(periodStart ? { gt: periodStart } : {}),
        lte: asOf,
      },
    },
    select: {
      amountCharged: true, neighborPays: true, platformFee: true, taxCollected: true,
      merchantNet: true, nonprofitShare: true, cardCostUplift: true,
      processorFeeActual: true, merchantTransferId: true, nonprofitTransferId: true,
    },
  });

  let gross = ZERO, platformFee = ZERO, salesTax = ZERO;
  let merchantHeld = ZERO, merchantPaid = ZERO, nonprofitPaid = ZERO;
  let cardCost = ZERO, processorActual = ZERO, nonprofitOwed = ZERO;

  for (const t of rows) {
    gross = gross.add(D(t.amountCharged ?? t.neighborPays ?? 0));
    platformFee = platformFee.add(D(t.platformFee));
    salesTax = salesTax.add(D(t.taxCollected));
    cardCost = cardCost.add(D(t.cardCostUplift ?? 0));
    processorActual = processorActual.add(D(t.processorFeeActual ?? 0));

    // A merchant's share is still OURS to hold until the transfer fires. That
    // distinction is the whole point: held money must not be swept to an
    // operating account, and paid money has already left the balance.
    const net = D(t.merchantNet);
    if (t.merchantTransferId) merchantPaid = merchantPaid.add(net);
    else merchantHeld = merchantHeld.add(net);

    // The nonprofit leg fires at the sale, so a missing transfer id means it
    // failed and that money is still sitting in the balance, owed.
    const share = D(t.nonprofitShare);
    if (t.nonprofitTransferId) nonprofitPaid = nonprofitPaid.add(share);
    else nonprofitOwed = nonprofitOwed.add(share);
  }

  const buckets: Bucket[] = [
    {
      key: 'salesTax', label: 'Sales tax owed to Mississippi', amount: salesTax,
      meaning: 'Collected on the state\u2019s behalf. Never revenue. Due by the 20th.',
      destination: 'Tax reserve',
    },
    {
      key: 'merchantHeld', label: 'Merchant funds still held', amount: merchantHeld,
      meaning: 'Belongs to merchants, waiting out the return window. Do not spend.',
      destination: 'Merchant float',
    },
    {
      key: 'nonprofitOwed', label: 'Nonprofit shares not yet sent', amount: nonprofitOwed,
      meaning: 'Should have transferred at sale. Anything here means a failed transfer.',
      destination: 'Merchant float',
    },
    {
      key: 'cardCostRecovered', label: 'Card cost recovered', amount: cardCost,
      meaning: 'Collected to cover Stripe\u2019s fee. Offsets a cost rather than being income.',
      destination: 'Operating',
    },
    {
      key: 'platformFee', label: 'Platform fee (yours)', amount: platformFee,
      meaning: 'Good Circles\u2019 actual revenue \u2014 the only part that is yours to spend.',
      destination: 'Operating',
    },
  ];

  // Everything collected, minus everything accounted for. Should be the
  // merchant money already paid out. Anything left over is a modelling error
  // and is surfaced rather than hidden.
  // Both already-transferred legs must be included. Omitting the nonprofit one
  // made every sale look like $1.50 was missing, which would have sent someone
  // hunting a discrepancy that did not exist.
  const allocated = buckets
    .reduce((a, b) => a.add(b.amount), ZERO)
    .add(merchantPaid)
    .add(nonprofitPaid);
  const unallocated = gross.sub(allocated);

  let stripeAvailable: Prisma.Decimal | null = null;
  let stripePending: Prisma.Decimal | null = null;
  let stripeSurplus: Prisma.Decimal | null = null;
  let stripeError: string | null = null;
  try {
    const bal = await getStripe().balance.retrieve();
    const usd = (arr: any[]) =>
      D(arr.filter((b) => b.currency === 'usd').reduce((s, b) => s + b.amount, 0)).div(100);
    stripeAvailable = usd(bal.available ?? []);
    stripePending = usd(bal.pending ?? []);
    // What must stay in the balance to meet obligations recorded against it.
    const owed = salesTax.add(merchantHeld).add(nonprofitOwed);
    stripeSurplus = stripeAvailable.sub(owed);
  } catch (err: any) {
    // The workflow must not be blocked by a transient Stripe failure. The page
    // says the balance is unknown rather than implying it is fine.
    stripeError = err?.message ?? String(err);
    logger.error('[Reconcile] Stripe balance lookup failed', { detail: stripeError });
  }

  return {
    periodStart, periodEnd: asOf, transactionCount: rows.length,
    grossCollected: gross, buckets, unallocated,
    merchantPaid, nonprofitPaid, processorFeeActual: processorActual,
    stripeAvailable, stripePending, stripeSurplus, stripeError,
    lastClosedAt: last?.closedAt ?? null,
  };
};

/**
 * Close the period. Everything up to `asOf` becomes reconciled and drops out of
 * the next run.
 *
 * Recomputed inside the write rather than trusting figures the client sends
 * back: a stale browser tab must not be able to lock a period against numbers
 * that are no longer true.
 */
export const closePeriod = async (
  closedByUserId: string,
  opts: { asOf?: Date; relayTransfersDone?: boolean; relayNote?: string } = {},
) => {
  const asOf = opts.asOf ?? new Date();
  const pending = await computePending(asOf);

  if (pending.transactionCount === 0) {
    const err: any = new Error('There is nothing to reconcile in this period.');
    err.status = 409;
    err.code = 'NOTHING_TO_RECONCILE';
    throw err;
  }

  const byKey = (k: string) => pending.buckets.find((b) => b.key === k)?.amount ?? ZERO;

  const period = await prisma.reconciliationPeriod.create({
    data: {
      periodStart: pending.periodStart,
      periodEnd: asOf,
      transactionCount: pending.transactionCount,
      grossCollected: pending.grossCollected,
      platformFee: byKey('platformFee'),
      salesTax: byKey('salesTax'),
      merchantHeld: byKey('merchantHeld'),
      merchantPaid: pending.merchantPaid,
      nonprofitPaid: pending.nonprofitPaid,
      cardCostRecovered: byKey('cardCostRecovered'),
      processorFeeActual: pending.processorFeeActual,
      stripeBalanceAtClose: pending.stripeAvailable,
      relayTransfersDone: opts.relayTransfersDone ?? false,
      relayNote: opts.relayNote ?? null,
      closedByUserId,
    },
  });

  logger.info('[Reconcile] period closed', {
    periodId: period.id,
    from: pending.periodStart?.toISOString() ?? 'beginning',
    to: asOf.toISOString(),
    transactions: pending.transactionCount,
    gross: pending.grossCollected.toString(),
  });

  return period;
};

export const listPeriods = async (limit = 24) =>
  prisma.reconciliationPeriod.findMany({ orderBy: { periodEnd: 'desc' }, take: limit });

/** Mark the Relay transfers for a closed period as actually made. */
export const markRelayDone = async (periodId: string, note?: string) =>
  prisma.reconciliationPeriod.update({
    where: { id: periodId },
    data: { relayTransfersDone: true, ...(note ? { relayNote: note } : {}) },
  });
