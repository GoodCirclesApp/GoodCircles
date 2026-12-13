import { prisma } from '../lib/prisma';
import { Decimal } from '@prisma/client/runtime/library';
import { WalletService } from './walletService';
import { getStripe } from './stripeService';
import { logger } from '../utils/logger';

const toCents = (d: Decimal | number | string): number =>
  Math.round(new Decimal(d as any).toNumber() * 100);

export class RefundService {
  // Partial refund policy: the nonprofit donation is non-refundable once disbursed.
  // The neighbor receives back: merchantNet + platformFee (= neighborPays - nonprofitShare).
  // The merchant is debited their full net (COGS + profit share).
  // The platform treasury is debited the platform fee.
  // The nonprofit wallet is never touched on refund — they retain the donation and the
  // merchant retains the associated tax deduction incentive.
  static async refundTransaction(transactionId: string, initiatedBy: string, requesterRole: string, reason?: string) {
    const tx = await prisma.transaction.findUnique({
      where: { id: transactionId },
      include: {
        merchant: { include: { user: true } },
        nonprofit: { include: { user: true } },
        refund: true,
      },
    });

    if (!tx) throw new Error('Transaction not found');

    // Authorization: only the buyer, the owning merchant, or a platform admin may
    // refund a transaction. (Prevents IDOR refunds via guessed transaction IDs.)
    const isNeighbor = tx.neighborId === initiatedBy;
    const isMerchant = tx.merchant?.userId === initiatedBy;
    const isAdmin = requesterRole === 'PLATFORM';
    if (!isNeighbor && !isMerchant && !isAdmin) {
      const err: any = new Error('Forbidden: you are not authorized to refund this transaction');
      err.status = 403;
      throw err;
    }

    if (tx.refund) throw new Error('Transaction has already been refunded');

    if (tx.paymentMethod !== 'INTERNAL') {
      return await RefundService.refundCardTransaction(tx, initiatedBy, reason);
    }

    // The refund amount = what the neighbor paid minus the non-refundable donation.
    // Algebraically equivalent to merchantNet + platformFee.
    const neighborRefundAmount = tx.merchantNet.add(tx.platformFee);

    return prisma.$transaction(async (client) => {
      if (tx.paymentMethod === 'INTERNAL') {
        // 1. Credit neighbor (purchase price less the non-refundable donation)
        await WalletService.fundWallet(
          tx.neighborId,
          neighborRefundAmount.toNumber(),
          `Recapture refund for transaction ${transactionId} (donation non-refundable)`,
          client
        );

        // 2. Debit merchant (their COGS + profit share)
        const merchantWallet = await WalletService.getOrCreateWallet(tx.merchant.userId, client);
        if (merchantWallet.balance.lt(tx.merchantNet)) {
          throw new Error('Merchant has insufficient balance to process refund');
        }
        const newMerchantBalance = merchantWallet.balance.sub(tx.merchantNet);
        await client.wallet.update({ where: { id: merchantWallet.id }, data: { balance: newMerchantBalance } });
        await client.ledgerEntry.create({
          data: {
            walletId: merchantWallet.id,
            transactionId,
            entryType: 'DEBIT',
            amount: tx.merchantNet,
            balanceAfter: newMerchantBalance,
            description: `Refund reversal for transaction ${transactionId}`,
          },
        });

        // 3. Debit platform treasury (platform fee returned to neighbor)
        const treasuryAfterRefund = await client.platformAccount.upsert({
          where: { id: 'gc-platform-treasury' },
          create: { id: 'gc-platform-treasury', balance: 0, totalRevenue: 0 },
          update: { balance: { decrement: tx.platformFee } },
        });
        await client.platformLedgerEntry.create({
          data: {
            accountId: 'gc-platform-treasury',
            entryType: 'PLATFORM_FEE',
            amount: tx.platformFee.neg(),
            balanceAfter: treasuryAfterRefund.balance,
            transactionId,
            description: `Platform fee returned on refund ${transactionId}`,
          },
        });

        // Nonprofit wallet is intentionally NOT debited — donation is final and non-refundable.
      }
      // Only INTERNAL transactions reach this point; card refunds are refused above
      // until an actual Stripe refund call exists here.

      const refund = await client.transactionRefund.create({
        data: {
          transactionId,
          initiatedBy,
          reason: reason ?? null,
          neighborRefund: neighborRefundAmount,
          merchantDebit: tx.merchantNet,
          nonprofitDebit: new Decimal(0), // Donation is non-refundable
          platformDebit: tx.platformFee,
          refundedToWallet: tx.paymentMethod === 'INTERNAL',
        },
      });

      return refund;
    });
  }

  static async getRefund(transactionId: string) {
    return prisma.transactionRefund.findUnique({ where: { transactionId } });
  }

  /**
   * Refund a card sale.
   *
   * Ordering is deliberate and it is a judgement, not an accident. The buyer is
   * refunded FIRST, before the merchant's transfer is reversed. If the reversal
   * then fails — most likely because the connected account has spent the money
   * — the platform is temporarily short and has to chase the merchant, while the
   * buyer is already whole. The other order protects the platform's balance and
   * leaves a wronged customer waiting on a second API call that may also fail.
   * For a platform asking people to trust it with community money, the buyer
   * comes first and the shortfall is ours to carry and to pursue.
   *
   * Both Stripe calls carry idempotency keys derived from the transaction id, so
   * a retry after a crash between the API call and the database write returns
   * the SAME refund rather than issuing a second one. That matters because the
   * duplicate guard in the caller is a database row that may not have been
   * written yet.
   *
   * The nonprofit's share is never reversed: the donation is final by policy, and
   * the buyer's refund is reduced by exactly that amount.
   */
  static async refundCardTransaction(tx: any, initiatedBy: string, reason?: string) {
    // Only a settled sale can be refunded. A PENDING card row means the customer
    // was redirected to Stripe and never completed, so there is nothing to return;
    // refunding it would pay out money that was never collected.
    if (tx.status !== 'COMPLETED') {
      const err: any = new Error(
        `Only a completed sale can be refunded. This transaction is ${tx.status}. ` +
        (tx.status === 'PENDING'
          ? 'A pending card sale was never captured, so no money has been taken.'
          : 'No refund has been recorded.')
      );
      err.status = 409;
      throw err;
    }

    const paymentRef: string | null = tx.stripePaymentIntentId ?? null;
    const chargeRef: string | null = tx.stripeChargeId ?? null;
    if (!paymentRef && !chargeRef) {
      const err: any = new Error(
        'This card sale has no Stripe payment reference recorded, so it cannot be refunded ' +
        'automatically. Refund it in the Stripe dashboard and reconcile it here afterwards. ' +
        'No refund has been recorded.'
      );
      err.status = 409;
      throw err;
    }

    const stripe = getStripe();
    const neighborRefundAmount: Decimal = tx.merchantNet.add(tx.platformFee);

    if (neighborRefundAmount.lte(0)) {
      const err: any = new Error(
        'The refundable amount on this sale is zero once the non-refundable donation is ' +
        'excluded, so there is nothing to return.'
      );
      err.status = 409;
      throw err;
    }

    // ── 1. Make the buyer whole ──────────────────────────────────────────
    let stripeRefundId: string;
    try {
      const refundResult = await stripe.refunds.create(
        {
          ...(paymentRef ? { payment_intent: paymentRef } : { charge: chargeRef as string }),
          amount: toCents(neighborRefundAmount),
          reason: 'requested_by_customer',
          // Carries our id into Stripe so a refund can be reconciled from either
          // side. We do not store the Stripe refund id locally yet.
          metadata: {
            goodCirclesTransactionId: tx.id,
            initiatedBy,
            nonRefundableDonation: tx.nonprofitShare.toString(),
          },
        },
        { idempotencyKey: `gc-refund-buyer-${tx.id}` },
      );
      stripeRefundId = refundResult.id;
    } catch (err: any) {
      // Nothing has been recorded and nothing has moved: fail loudly and leave
      // the transaction refundable so it can be retried.
      logger.error('[Refund] Stripe refund failed — nothing recorded', {
        transactionId: tx.id,
        message: err?.message,
      });
      const wrapped: any = new Error(
        `The card refund could not be completed at Stripe: ${err?.message ?? 'unknown error'}. ` +
        'No refund has been recorded, so this can be retried.'
      );
      wrapped.status = 502;
      throw wrapped;
    }

    // ── 2. Recover the merchant's share ──────────────────────────────────
    let merchantReversalId: string | null = null;
    let reversalError: string | null = null;
    if (tx.merchantTransferId && tx.merchantNet.gt(0)) {
      try {
        const reversal = await stripe.transfers.createReversal(
          tx.merchantTransferId,
          {
            amount: toCents(tx.merchantNet),
            metadata: { goodCirclesTransactionId: tx.id, refundId: stripeRefundId },
          },
          { idempotencyKey: `gc-refund-reversal-${tx.id}` },
        );
        merchantReversalId = reversal.id;
      } catch (err: any) {
        // The buyer is already refunded. Record the shortfall rather than
        // throwing: throwing here would leave a refunded card with no refund
        // row, which would let the whole refund run a second time.
        reversalError = err?.message ?? 'unknown error';
        logger.error('[Refund] merchant transfer reversal FAILED — platform is short', {
          transactionId: tx.id,
          merchantTransferId: tx.merchantTransferId,
          amount: tx.merchantNet.toString(),
          stripeRefundId,
          message: reversalError,
        });
      }
    }

    // ── 3. Record it ─────────────────────────────────────────────────────
    const refund = await prisma.$transaction(async (client) => {
      const created = await client.transactionRefund.create({
        data: {
          transactionId: tx.id,
          initiatedBy,
          reason: reason ?? null,
          neighborRefund: neighborRefundAmount,
          merchantDebit: tx.merchantNet,
          nonprofitDebit: new Decimal(0),   // donation is non-refundable
          platformDebit: tx.platformFee,
          refundedToWallet: false,          // returned to the card, not a wallet
        },
      });

      await client.transaction.update({
        where: { id: tx.id },
        data: {
          status: 'REFUNDED',
          // Keep the failure visible on the transaction itself, which is what an
          // operator looks at. Left null when the reversal succeeded.
          ...(reversalError
            ? { transferError: `Refund reversal failed: ${reversalError}` }
            : {}),
        },
      });

      return created;
    });

    logger.warn('[Refund] card sale refunded', {
      transactionId: tx.id,
      stripeRefundId,
      merchantReversalId,
      buyerRefunded: neighborRefundAmount.toString(),
      donationRetained: tx.nonprofitShare.toString(),
      reversalFailed: !!reversalError,
    });

    return {
      ...refund,
      stripeRefundId,
      merchantReversalId,
      // Surfaced so the caller can tell the operator that the buyer is whole but
      // the merchant still owes the platform.
      merchantReversalFailed: !!reversalError,
      merchantReversalError: reversalError,
    };
  }
}
