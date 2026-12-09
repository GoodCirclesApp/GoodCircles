import { Decimal } from '@prisma/client/runtime/library';
import { prisma } from '../lib/prisma';
import { getStripe } from './stripeService';
import { logger } from '../utils/logger';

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
  status: 'COMPLETE' | 'PARTIAL' | 'FAILED' | 'SKIPPED';
  merchantTransferId: string | null;
  nonprofitTransferId: string | null;
  /** Why nothing was sent, when status is SKIPPED. */
  skippedReason?: string;
  errors: Array<{ leg: 'merchant' | 'nonprofit'; message: string }>;
};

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
  if (tx.status !== 'COMPLETED') {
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

  const merchantAccount = tx.merchant?.stripeAccountId;
  const nonprofitAccount = tx.nonprofit?.stripeAccountId;
  if (!merchantAccount || !nonprofitAccount) {
    out.status = 'SKIPPED';
    out.skippedReason = 'a payee has no Stripe account; cannot transfer';
    return out;
  }

  const merchantCents = toCents(tx.merchantNet);
  const nonprofitCents = toCents(tx.nonprofitShare);

  // Credits are platform-funded: the neighbor paid the obligation MINUS credits,
  // but the merchant and nonprofit are owed their full share regardless. So when
  // credits were applied the platform pays out more than it collected on this
  // sale, out of its own float. That is the intended economics of a closed-loop
  // credit, not an error -- but it is a cash-flow fact worth seeing, because at
  // volume it is the platform's working capital.
  const collectedCents = tx.amountCharged ? toCents(tx.amountCharged) : toCents(tx.neighborPays ?? 0);
  if (merchantCents + nonprofitCents > collectedCents) {
    logger.info('[Transfer] payout exceeds amount collected (platform-funded credits)', {
      transactionId,
      collectedCents,
      payoutCents: merchantCents + nonprofitCents,
      appliedCredits: String(tx.appliedCredits ?? 0),
    });
  }

  const stripe = getStripe();
  const transferGroup = tx.id;

  await prisma.transaction.update({
    where: { id: tx.id },
    data: { transferAttemptedAt: new Date() },
  });

  // ── Leg 1: merchant ──────────────────────────────────────────────────────
  if (!tx.merchantTransferId && merchantCents > 0) {
    try {
      const transfer = await stripe.transfers.create(
        {
          amount: merchantCents,
          currency: 'usd',
          destination: merchantAccount,
          transfer_group: transferGroup,
          metadata: { transactionId: tx.id, leg: 'merchant' },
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

  if (merchantDone && nonprofitDone) out.status = 'COMPLETE';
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

  if (out.status === 'FAILED') {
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
      status: 'COMPLETED',
      paymentMethod: { not: 'INTERNAL' },
      OR: [{ merchantTransferId: null }, { nonprofitTransferId: null }],
    },
    orderBy: { createdAt: 'asc' },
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
