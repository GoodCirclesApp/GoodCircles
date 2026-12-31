import { prisma } from '../lib/prisma';
import { Decimal } from '@prisma/client/runtime/library';
import { getStripe, connectedAccountAvailable } from './stripeService';
import { logger } from '../utils/logger';
import { WITHHELD_PREFIX } from './transferService';
import { sendRefundEmail, sendMerchantRefundEmail } from './emailService';

const toCents = (d: Decimal | number | string): number =>
  Math.round(new Decimal(d as any).toNumber() * 100);

/**
 * How long after a sale settles a refund may still be requested, in days.
 *
 * Matches what the merchant and neighbour guides promise. A platform admin is
 * not bound by it -- see the check itself for why.
 */
export const REFUND_WINDOW_DAYS = Number(process.env.REFUND_WINDOW_DAYS ?? 14);

const refuse = (message: string, status: number, code?: string) => Object.assign(new Error(message), { status, code });

/** Who is asking, relative to this sale. A buyer asks for a refund; they cannot issue one. */
const authorityOver = (tx: any, userId: string, role: string): 'MERCHANT' | 'PLATFORM' | null =>
  role === 'PLATFORM' ? 'PLATFORM' : tx.merchant?.userId === userId ? 'MERCHANT' : null;

/** Sales being refunded right now, so a double click cannot run one refund twice. */
const inProgress = new Set<string>();

export class RefundService {
  /**
   * What a refund would do, before anyone commits to it: who gets what, who
   * pays, and whether it is allowed. Both refund screens show exactly this, so
   * neither works the sums out for itself.
   */
  static async preview(transactionId: string, userId: string, role: string) {
    const tx: any = await prisma.transaction.findUnique({
      where: { id: transactionId },
      include: {
        merchant: { select: { userId: true, businessName: true } },
        nonprofit: { select: { orgName: true } },
        neighbor: { select: { firstName: true, lastName: true } },
        productService: { select: { name: true, type: true } },
        refund: true,
      },
    });
    const as = tx && authorityOver(tx, userId, role === 'PLATFORM_VIEWER' ? 'PLATFORM' : role);
    // The same answer for "not yours" and "no such sale", so ids cannot be probed.
    if (!as) throw refuse('That sale was not found.', 404);

    const paid = Number(tx.amountCharged ?? tx.neighborPays ?? 0);
    const tax = Number(tx.taxCollected ?? 0);
    const toBuyer = Number(tx.merchantNet) + Number(tx.platformFee) + tax;
    const closesAt = new Date((tx.completedAt ?? tx.createdAt).getTime() + REFUND_WINDOW_DAYS * 86400_000);
    const sent = !!tx.merchantTransferId && !tx.merchantTransferId.startsWith(WITHHELD_PREFIX);
    const why = tx.refund ? 'This sale has already been refunded.'
      : tx.status !== 'COMPLETED' ? 'No payment was completed for this sale, so there is nothing to refund.'
      : !tx.stripePaymentIntentId && !tx.stripeChargeId ? 'There is no card payment on record for this sale, so it cannot be refunded here.'
      : as === 'MERCHANT' && Date.now() > closesAt.getTime() ? `The ${REFUND_WINDOW_DAYS}-day refund window has closed. Email payments@goodcircles.org if you still want to refund it.`
      : null;
    return {
      transactionId: tx.id,
      item: tx.productService?.name ?? 'Item no longer listed',
      quantity: tx.quantity ?? 1,
      buyer: [tx.neighbor?.firstName, tx.neighbor?.lastName].filter(Boolean).join(' ') || 'A neighbor',
      merchant: tx.merchant?.businessName ?? 'Merchant',
      nonprofit: tx.nonprofit?.orgName ?? 'the nonprofit',
      paid,
      toBuyer: Math.round(toBuyer * 100) / 100,
      salesTax: tax,
      nonprofitKeeps: Number(tx.nonprofitShare),
      cardCostKept: Math.max(0, Math.round((paid - toBuyer - Number(tx.nonprofitShare)) * 100) / 100),
      fromMerchant: Number(tx.merchantNet),
      fromPlatform: Number(tx.platformFee),
      // Already paid out means it has to be taken back; otherwise it is simply never sent.
      merchantAlreadyPaid: sent,
      canRestock: as === 'MERCHANT' && tx.productService?.type === 'PRODUCT' && (tx.stockHeld ?? 0) > 0,
      closesAt,
      allowed: !why,
      why,
    };
  }

  // Partial refund policy: the nonprofit donation is non-refundable once disbursed.
  // The neighbor receives back: merchantNet + platformFee (= neighborPays - nonprofitShare).
  // The merchant is debited their full net (COGS + profit share).
  // The platform treasury is debited the platform fee.
  // The nonprofit wallet is never touched on refund — they retain the donation and the
  // merchant retains the associated tax deduction incentive.
  static async refundTransaction(
    transactionId: string,
    initiatedBy: string,
    requesterRole: string,
    reason?: string,
    /**
     * Proceed even though the merchant's Stripe balance will not cover the
     * reversal, accepting that the platform absorbs the shortfall.
     *
     * Only a platform admin can set this, and only deliberately. Without it a
     * refund that cannot be recovered is refused rather than quietly costing
     * the platform the merchant's entire net.
     */
    acknowledgeShortfall = false,
  ) {
    const tx = await prisma.transaction.findUnique({
      where: { id: transactionId },
      include: {
        merchant: { include: { user: true } },
        nonprofit: { include: { user: true } },
        refund: true,
      },
    });

    if (!tx) throw new Error('Transaction not found');

    // Authorization: the merchant who made the sale, or the platform. Nobody else.
    // A buyer used to be allowed here, which meant anyone could take their money
    // back within 14 days and keep the goods. They ask; the seller or Good
    // Circles decides.
    const as = authorityOver(tx, initiatedBy, requesterRole);
    if (!as) {
      throw refuse(
        tx.neighborId === initiatedBy
          ? 'Refunds are issued by the merchant or by Good Circles. Contact the merchant, or email hello@goodcircles.org with your order number.'
          : 'Forbidden: you are not authorized to refund this transaction', 403);
    }
    const isAdmin = as === 'PLATFORM';

    if (tx.refund) throw refuse('This sale has already been refunded.', 409);

    // ── The refund window ────────────────────────────────────────────────
    //
    // Until now there was none: a refund could be demanded any time, forever,
    // while both guides told buyers and merchants a sale was settled after 14
    // days. The guides promised a limit the system did not have.
    //
    // The clock runs from when the sale SETTLED, not from delivery, because no
    // delivery date is recorded anywhere. For a local marketplace where most
    // goods change hands in person those are usually the same day, but for
    // anything posted they are not, and the guides say "of purchase" to match
    // what is actually enforced rather than describing a date we cannot see.
    //
    // A platform admin is deliberately exempt. Chargebacks arrive for up to 120
    // days whatever this says, courts and card networks do not care about a
    // marketplace's window, and refusing a refund the platform has already been
    // ordered to make would be worse than useless. The window governs what a
    // buyer or a merchant can do unilaterally; it is not a cap on the business.
    const settledAt = tx.completedAt ?? tx.createdAt;
    if (!isAdmin && settledAt) {
      const ageDays = (Date.now() - settledAt.getTime()) / 86400_000;
      if (ageDays > REFUND_WINDOW_DAYS) {
        const err: any = new Error(
          `This sale is outside the ${REFUND_WINDOW_DAYS}-day refund window ` +
          `(settled ${Math.floor(ageDays)} days ago). Contact support if you ` +
          `believe it should still be refunded.`,
        );
        err.status = 409;
        err.code = 'REFUND_WINDOW_CLOSED';
        throw err;
      }
    }

    // EVERY refund goes through Stripe. The custodial-wallet refund path that
    // used to live here is gone.
    //
    // Why: moving money by crediting and debiting internal balances is
    // stored-value activity, which is the money-transmitter exposure that
    // `enable_internal_banking` exists to avoid — it is false in production, and
    // walletService.processInternalTransaction already throws for every caller
    // while it is. So an INTERNAL sale cannot be created today, and refunding
    // one by shuffling custodial balances would reintroduce exactly the risk the
    // rest of the system is arranged to avoid.
    //
    // A refund is a reversal of a payment. It belongs on the rail the payment
    // arrived on.
    if (tx.paymentMethod === 'INTERNAL') {
      const err: any = new Error(
        'This sale was settled from an internal wallet balance, and refunds no longer move ' +
        'custodial balances — every refund goes through Stripe, on the rail the payment arrived ' +
        'on. There is no Stripe charge behind this sale to reverse. Nothing has been recorded. ' +
        'Resolve it directly with the buyer and record it outside the platform.'
      );
      err.status = 409;
      throw err;
    }

    if (inProgress.has(tx.id)) throw refuse('This refund is already being processed.', 409);
    inProgress.add(tx.id);
    try {
      return await RefundService.refundCardTransaction(tx, initiatedBy, reason, requesterRole, acknowledgeShortfall);
    } finally { inProgress.delete(tx.id); }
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
  static async refundCardTransaction(
    tx: any,
    initiatedBy: string,
    reason?: string,
    requesterRole?: string,
    acknowledgeShortfall = false,
  ) {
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

    // Sales tax is returned in full with the sale.
    //
    // It is the state's money, not Good Circles'. The goods came back, so the
    // sale of goods is undone and Mississippi credits the tax on returned
    // merchandise against the next return -- which makes refunding it
    // cash-neutral to the platform. Retaining any part of it would mean either
    // keeping tax already reclaimed from the state, or having overpaid the
    // state on a sale that did not stand.
    //
    // The retained nonprofit contribution is therefore treated as a
    // non-taxable retained amount. Whether that retention is itself taxable in
    // Mississippi is a question for an accountant; returning all the tax is the
    // reading that neither short-changes the buyer nor the state.
    //
    // Rows written before tax collection began carry 0 here, so their refunds
    // are unchanged.
    const taxRefund: Decimal = new Decimal(tx.taxCollected ?? 0);
    const neighborRefundAmount: Decimal = tx.merchantNet.add(tx.platformFee).add(taxRefund);

    if (neighborRefundAmount.lte(0)) {
      const err: any = new Error(
        'The refundable amount on this sale is zero once the non-refundable donation is ' +
        'excluded, so there is nothing to return.'
      );
      err.status = 409;
      throw err;
    }

    // ── 0. Can the merchant's share actually be recovered? ───────────────
    //
    // Stripe lists this among its own marketplace best practices, and the
    // reason is mechanical: a transfer reversal is only possible while the
    // destination account still holds the funds. Checking AFTER refunding the
    // card means discovering a shortfall that is already unrecoverable.
    //
    // The sums are lopsided. The platform earns $0.30 on a $93.00 order; a
    // failed reversal costs it $86.70. That is the largest single exposure in
    // this whole path -- far larger than the non-refundable donation it is
    // usually discussed alongside.
    let shortfallWarning: string | null = null;
    if (tx.merchantTransferId && !tx.merchantTransferId.startsWith(WITHHELD_PREFIX) && tx.merchantNet.gt(0) && tx.merchant?.stripeAccountId) {
      try {
        const available = await connectedAccountAvailable(tx.merchant.stripeAccountId);
        if (new Decimal(available).lessThan(tx.merchantNet)) {
          const short = tx.merchantNet.sub(new Decimal(available));
          const detail =
            `the merchant's Stripe balance holds $${available.toFixed(2)} but recovering this ` +
            `refund needs $${tx.merchantNet.toFixed(2)}, leaving $${short.toFixed(2)} that ` +
            'Good Circles would absorb';

          if (!(acknowledgeShortfall && requesterRole === 'PLATFORM')) {
            const err: any = new Error(
              `This refund cannot be fully recovered: ${detail}. Nothing has been refunded. ` +
              'A platform administrator can proceed anyway, which accepts the shortfall, or ' +
              'wait until the merchant has the balance to cover it.'
            );
            err.status = 409;
            err.shortfall = short.toString();
            err.merchantAvailable = available;
            throw err;
          }
          // Proceeding knowingly. Record why, so the loss is explicable later.
          shortfallWarning = detail;
          logger.warn('[Refund] proceeding with an unrecoverable refund by admin decision', {
            transactionId: tx.id, initiatedBy, shortfall: short.toString(),
          });
        }
      } catch (err: any) {
        if (err?.status === 409) throw err;
        // A balance we cannot read is not a reason to strand the buyer. Note it
        // and continue -- the reversal below still reports its own failure.
        shortfallWarning = `merchant balance could not be checked: ${err?.message ?? 'unknown error'}`;
        logger.error('[Refund] balance pre-check failed; continuing', {
          transactionId: tx.id, message: err?.message,
        });
      }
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
            // Carried so a sales-tax filing can be reconciled from Stripe alone.
            salesTaxReturned: taxRefund.toString(),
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
    //
    // If the share was never transferred -- the ordinary case now, since it is
    // held in the platform balance until the return window closes -- there is
    // nothing to recover. Cancel the pending transfer so it never fires. This
    // is the whole point of deferring: no reversal, no failed reversal, no debt
    // to chase, and no dependence on the merchant's balance still holding the
    // money. The reversal path below only runs for a sale already paid out.
    let merchantReversalId: string | null = null;
    let reversalError: string | null = null;

    if (!tx.merchantTransferId && tx.merchantTransferDueAt) {
      await prisma.transaction.update({
        where: { id: tx.id },
        data: { merchantTransferDueAt: null },
      });
      logger.info('[Refund] cancelled a scheduled merchant transfer; nothing to reverse', {
        transactionId: tx.id,
        amount: tx.merchantNet.toString(),
      });
    }

    // This sale's share was never sent: it paid down an earlier debt. The sale is
    // now undone, so the debt it paid down comes back.
    const withheld = !!tx.merchantTransferId?.startsWith(WITHHELD_PREFIX);
    if (withheld && tx.merchantId) {
      await prisma.merchant.update({ where: { id: tx.merchantId }, data: { owedToPlatform: { increment: tx.merchantNet } } });
    }

    if (tx.merchantTransferId && !withheld && tx.merchantNet.gt(0)) {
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

        // Record the debt so it can be recovered from the merchant's next
        // transfer. Stripe names this mechanism itself: reconcile what is owed
        // back "by reducing subsequent transfer amounts or by reversing
        // transfers". Without this the shortfall was only ever a log line, and
        // a log line does not get the money back.
        //
        // Deliberately outside the transaction below: a failure to record the
        // debt must not roll back the refund record, which is what stops the
        // whole refund running twice.
        if (tx.merchantId) {
          try {
            await prisma.merchant.update({
              where: { id: tx.merchantId },
              data: { owedToPlatform: { increment: tx.merchantNet } },
            });
            logger.warn('[Refund] shortfall recorded against the merchant', {
              transactionId: tx.id,
              merchantId: tx.merchantId,
              amount: tx.merchantNet.toString(),
            });
          } catch (debtErr: any) {
            // Now genuinely unrecoverable without a person. Say so loudly.
            logger.error('[Refund] could not record the shortfall — manual recovery needed', {
              transactionId: tx.id,
              merchantId: tx.merchantId,
              amount: tx.merchantNet.toString(),
              message: debtErr?.message,
            });
          }
        }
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

    // The buyer hears from us, not from their bank statement two weeks later.
    // In its own shell: the refund is already done, and nothing about the email
    // may make it look as if it failed.
    void (async () => {
     const s: any = await prisma.transaction.findUnique({
      where: { id: tx.id },
      select: { amountCharged: true, neighbor: { select: { email: true, firstName: true } }, productService: { select: { name: true } } },
    });
     if (s?.neighbor) await sendRefundEmail({
      to: s.neighbor.email, toName: s.neighbor.firstName ?? 'Neighbor',
      productName: s.productService?.name ?? 'your purchase', merchantName: tx.merchant?.businessName ?? 'the merchant',
      refunded: Number(neighborRefundAmount), charged: Number(s.amountCharged ?? 0),
      contribution: Number(tx.nonprofitShare), nonprofitName: tx.nonprofit?.orgName ?? 'your nonprofit', transactionId: tx.id,
     });
     // A merchant whose sale Good Circles refunded must not find out from a smaller payout.
     if (requesterRole === 'PLATFORM' && tx.merchant?.user?.email && tx.merchant.userId !== initiatedBy) await sendMerchantRefundEmail({
      to: tx.merchant.user.email, businessName: tx.merchant.businessName, productName: s?.productService?.name ?? 'an item',
      merchantAmount: Number(tx.merchantNet), alreadyPaid: !!tx.merchantTransferId && !withheld, reason: reason ?? null, transactionId: tx.id,
     });
    })().catch((err: any) => logger.error('[Refund] email failed', { transactionId: tx.id, detail: err?.message ?? String(err) }));

    logger.warn('[Refund] card sale refunded', {
      transactionId: tx.id,
      stripeRefundId,
      merchantReversalId,
      buyerRefunded: neighborRefundAmount.toString(),
      donationRetained: tx.nonprofitShare.toString(),
      salesTaxReturned: taxRefund.toString(),
      reversalFailed: !!reversalError,
    });

    return {
      ...refund,
      merchantId: tx.merchantId,
      stripeRefundId,
      merchantReversalId,
      // Surfaced so the caller can tell the operator that the buyer is whole but
      // the merchant still owes the platform.
      merchantReversalFailed: !!reversalError,
      merchantReversalError: reversalError,
      // Set when the refund was known in advance to be unrecoverable, or when
      // the merchant's balance could not be read. Null on a clean refund.
      shortfallWarning,
    };
  }
}
