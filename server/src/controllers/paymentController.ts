import { Request, Response } from 'express';
import { prisma } from '../lib/prisma';
import { AuthRequest } from '../middleware/authMiddleware';
import { getStripe, createCheckoutSession, assertAccountReady } from '../services/stripeService';
import { calculateDistribution } from '../services/transactionService';
import { neighborPaysFromTransaction } from '../lib/splitRates';
import { logger } from '../utils/logger';
import { CreditService } from '../services/creditService';
import { ReferralService } from '../services/referralService';
import { sendMerchantOrderEmail, sendCustomerReceiptEmail } from '../services/emailService';
import { cardPriceFromCashPrice, cardCostUplift } from '../lib/cardPricing';
import { payoutTransaction } from '../services/transferService';
import { TreasuryService } from '../services/treasuryService';
import { Decimal } from '@prisma/client/runtime/library';
import { FeatureFlagService } from '../services/featureFlagService';



export const createCheckout = async (req: AuthRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });

  const { items, discountWaived, initiativeId, creditsToApply = 0 } = req.body;

  try {
    // 1. Fetch user and settings
    const neighbor = await prisma.user.findUnique({
      where: { id: req.user.id },
      include: { electedNonprofit: true }
    });

    if (!neighbor?.electedNonprofitId) {
      return res.status(400).json({ error: 'Please elect a nonprofit before checkout' });
    }

    const discountMode = neighbor.discountMode as 'PRICE_REDUCTION' | 'PLATFORM_CREDITS';

    // 2. Calculate total and distribution
    let totalGross = 0;
    const itemDetails = [];
    
    for (const item of items) {
      const ps = await prisma.productService.findUnique({
        where: { id: item.id },
        // The merchant's own user is included so the seller's email confirmation
        // can be checked below without a second round trip per item.
        include: { merchant: { include: { user: { select: { emailVerifiedAt: true } } } } }
      });
      if (!ps) continue;
      totalGross += Number(ps.price) * item.quantity;
      itemDetails.push({ ps, quantity: item.quantity });
    }

    const nonprofit = await prisma.nonprofit.findUnique({
      where: { id: neighbor.electedNonprofitId }
    });

    if (!nonprofit?.stripeAccountId) {
      return res.status(400).json({ error: 'Selected nonprofit is not yet onboarded for payments' });
    }

    // A Transaction belongs to exactly ONE merchant, and the split is written to
    // that merchant's row. Summing a cart that spans several merchants and then
    // attributing the whole sale to itemDetails[0] silently pays the first
    // merchant for the second merchant's goods, so refuse it rather than
    // mis-attribute. Supporting a mixed cart means one Transaction per merchant
    // sharing a transfer_group, which belongs with the Connect transfer work.
    const merchantIds = Array.from(new Set(itemDetails.map((d) => d.ps.merchantId)));
    if (merchantIds.length > 1) {
      return res.status(400).json({
        error:
          'A single checkout can only include items from one merchant. Please check out each merchant separately.',
        merchantCount: merchantIds.length,
      });
    }

    const merchant = itemDetails[0].ps.merchant;

    // Selling waits on the seller's confirmation too, not just the buyer's.
    // Phrased so the shopper understands this is not their problem and not their
    // fault — they have done nothing wrong and there is nothing for them to fix.
    if (!merchant.user?.emailVerifiedAt) {
      logger.warn('[Checkout] refused — the seller has not confirmed their email address', {
        merchantId: merchant.id,
      });
      return res.status(409).json({
        error:
          'This merchant has not finished setting up their account yet, so their items ' +
          'cannot be bought at the moment. Nothing has been charged.',
        reason: 'SELLER_EMAIL_NOT_CONFIRMED',
      });
    }

    if (!merchant.stripeAccountId) {
      return res.status(400).json({ error: 'Merchant is not yet onboarded for payments' });
    }

    // A stripeAccountId exists from the moment onboarding STARTS, so the two
    // checks above only prove someone opened the Stripe form. Verify with
    // Stripe that both accounts can actually receive and pay out before taking
    // the customer's money -- and before writing a PENDING ledger row, so a
    // refused checkout leaves nothing behind. Throws; the catch below maps
    // err.statusCode to the response.
    await assertAccountReady(merchant.stripeAccountId, 'merchant');
    await assertAccountReady(nonprofit.stripeAccountId, 'nonprofit');

    const distribution = calculateDistribution(
      totalGross,
      itemDetails.reduce((acc, item) => acc + (Number(item.ps.cogs) * item.quantity), 0),
      discountWaived,
      false, // Stripe checkout is not an internal transaction
      discountMode,
      creditsToApply
    );

    // 3. Create a pending transaction in our DB
    const transaction = await prisma.transaction.create({
      data: {
        neighborId: req.user.id,
        merchantId: merchant.id,
        productServiceId: itemDetails[0].ps.id,
        nonprofitId: nonprofit.id,
        grossAmount: totalGross,
        discountAmount: distribution.neighborDiscount,
        nonprofitShare: distribution.nonprofitShare,
        platformFee: distribution.platformFee,
        merchantNet: distribution.merchantNet,
        paymentMethod: 'CARD',
        discountWaived,
        waivedToInitiativeId: initiativeId,
        discountMode,
        appliedCredits: distribution.appliedCredits,
        // Written BEFORE the customer is redirected to Stripe, so it is PENDING
        // until checkout.session.completed arrives. An abandoned checkout stays
        // PENDING forever and is excluded from every financial aggregate.
        status: 'PENDING',
        neighborPays: distribution.neighborPays,
        // Dual pricing: neighborPays is the CASH price and carries the split;
        // the card price is what is actually charged. The uplift is
        // pass-through and is never added to neighborPays or split.
        amountCharged: cardPriceFromCashPrice(distribution.neighborPays),
        cardCostUplift: cardCostUplift(distribution.neighborPays),
      }
    });

    // 4. Create Stripe Checkout Session
    // The amount to pay is neighborPays
    const session = await createCheckoutSession({
      // The CARD price. Charging the cash price left the platform paying
      // ~2.9% + 30c out of a 1%-of-net-profit share -- a loss on every sale.
      amount: Math.round(cardPriceFromCashPrice(distribution.neighborPays).toNumber() * 100),
      currency: 'usd',
      merchantAccountId: merchant.stripeAccountId,
      nonprofitAccountId: nonprofit.stripeAccountId,
      metadata: {
        transactionId: transaction.id,
        neighborId: req.user.id,
      },
      successUrl: `${process.env.APP_URL}/checkout/success?session_id={CHECKOUT_SESSION_ID}`,
      cancelUrl: `${process.env.APP_URL}/checkout/cancel`,
    });

    // Persist the Stripe session id for refunds + reconciliation (PI/charge set in the webhook).
    await prisma.transaction.update({
      where: { id: transaction.id },
      data: { stripeCheckoutSessionId: session.id },
    });

    res.json({ url: session.url });
  } catch (err: any) {
    // This used to swallow the error entirely: a checkout that failed to start
    // returned a 500 and left no trace anywhere. Log it with the request id so
    // it lands in ErrorLog and can be traced.
    logger.error('[Payment] createCheckout failed', {
      requestId: (req as any).id,
      userId: req.user?.id,
      detail: err?.stack ?? String(err?.message ?? err),
      // Present when a Connect account failed the readiness check. These say
      // WHICH payee is not set up and what Stripe is still waiting on, which
      // is the difference between a usable alert and a bare 400.
      stripeReadinessRole: err?.stripeReadinessRole,
      stripeReadinessAccountId: err?.stripeReadinessAccountId,
      stripeReadinessReason: err?.stripeReadinessReason,
      stripeReadinessCurrentlyDue: err?.stripeReadinessCurrentlyDue,
    });
    // Honour a deliberate status (400 unready payee, 503 Stripe unreachable).
    // Everything unexpected stays a 500. The customer-facing message on a
    // thrown readiness error is written for them; never leak currently_due,
    // which can name a payee's personal verification documents.
    res.status(err?.statusCode ?? 500).json({ error: err.message });
  }
};

export const handleWebhook = async (req: Request, res: Response) => {
  const sig = req.headers['stripe-signature'];
  const stripe = getStripe();
  const endpointSecret = process.env.STRIPE_WEBHOOK_SECRET;

  // Fail closed if the signing secret is not configured — never process an
  // unverifiable payment webhook (compliance audit A2). Explicit guard replaces
  // the prior non-null assertion so the intent is unmistakable.
  if (!endpointSecret) {
    logger.error('[Payment] STRIPE_WEBHOOK_SECRET not set — rejecting webhook', {
      requestId: (req as any).id,
    });
    return res.status(503).send('Webhook not configured');
  }

  let event;

  try {
    event = stripe.webhooks.constructEvent(req.body, sig as string, endpointSecret);
  } catch (err: any) {
    return res.status(400).send(`Webhook Error: ${err.message}`);
  }

  // Idempotency: if this event id was already processed, ack and skip. Stripe redelivers
  // events on retry; a failed event is never marked (see the create at the end), so a
  // retry reprocesses it cleanly rather than being silently dropped.
  const alreadyProcessed = await prisma.processedWebhookEvent.findUnique({
    where: { eventId_source: { eventId: event.id, source: 'payment' } },
  });
  if (alreadyProcessed) {
    logger.info('[Payment] webhook event already processed — skipping', {
      requestId: (req as any).id, eventId: event.id, eventType: event.type,
    });
    return res.json({ received: true });
  }

  // From here on, a throw means the event is NOT marked processed, so Stripe
  // retries it. That is the right behaviour, but it is also silent: if the
  // handler fails every time, transactions stay PENDING, nobody is credited,
  // and the platform's figures quietly fall behind reality. Mark it critical so
  // the central error handler pushes an alert rather than only filing it.
  try {
  // A payment_intent.succeeded with purpose 'wallet_topup' used to credit the
  // member's custodial balance here. The wallet was removed on 22 December
  // 2026, and nothing creates those intents any more. An old one arriving late
  // is logged and acknowledged rather than erroring, so Stripe stops retrying
  // it -- but no balance is credited, because there is nowhere to credit.
  if (event.type === 'payment_intent.succeeded') {
    const pi = event.data.object as any;
    if (pi.metadata?.purpose === 'wallet_topup') {
      logger.warn('[Payment] ignoring a wallet top-up intent; custodial balances were removed', {
        requestId: (req as any).id, eventId: event.id, paymentIntentId: pi.id,
      });
    }
  }

  if (event.type === 'checkout.session.completed') {
    const session = event.data.object as any;
    const transactionId = session.metadata.transactionId;
    const bookingId = session.metadata.bookingId;

    if (bookingId) {
      await prisma.booking.update({
        where: { id: bookingId },
        data: { status: 'COMPLETED' }
      });
      logger.info('[Payment] booking marked COMPLETED via Stripe', {
        requestId: (req as any).id, eventId: event.id, bookingId,
      });
    }

    // Update transaction status or trigger payouts
    // In a real app, we'd use Stripe Transfers here to split the funds
    // For this demo, we'll just mark it as completed in our DB
    logger.info('[Payment] checkout session completed', {
      requestId: (req as any).id, eventId: event.id, transactionId,
    });

    // Handle Credits
    const transaction = await prisma.transaction.findUnique({
      where: { id: transactionId }
    });

    if (transaction) {
      // Promote PENDING -> COMPLETED. updateMany with status in the WHERE makes
      // this idempotent at the row level: a replayed event, or one arriving after
      // a refund, matches nothing and cannot resurrect the row. Only a PENDING
      // transaction can become COMPLETED.
      //
      // The platform treasury is credited in the SAME database transaction as
      // the promotion, and only when this call is the one that promoted the row.
      //
      // creditPlatformTreasury had no callers at all between 22 and 24 December
      // 2026: removing the custodial wallet took out both of the paths that used
      // to call it, and the service was lifted into its own file without being
      // re-wired to card settlement. So PlatformAccount and PlatformLedgerEntry
      // were written by nothing and the platform's own ledger stayed empty.
      // Nothing was lost -- every sale records its platformFee on the
      // Transaction row, which is what the referral coverage check reads -- but
      // the platform could not state its own revenue from its own ledger.
      //
      // Sharing the promotion's transaction is what makes this safe to retry: a
      // redelivered webhook finds the row already COMPLETED, promotes nothing,
      // and credits nothing, so the fee cannot be banked twice.
      const promoted = await prisma.$transaction(async (tx) => {
        const result = await tx.transaction.updateMany({
          where: { id: transaction.id, status: 'PENDING' },
          data: { status: 'COMPLETED', completedAt: new Date() },
        });

        if (result.count > 0) {
          const platformFee = new Decimal(transaction.platformFee as any);
          if (platformFee.greaterThan(0)) {
            await TreasuryService.creditPlatformTreasury(
              platformFee,
              'PLATFORM_FEE',
              `Platform fee on transaction ${transaction.id}`,
              transaction.id,
              tx,
            );
          }
        }

        return result;
      });

      if (promoted.count === 0 && transaction.status !== 'COMPLETED') {
        logger.warn('[Payment] transaction not promoted to COMPLETED', {
          requestId: (req as any).id, eventId: event.id,
          transactionId: transaction.id, status: transaction.status, expected: 'PENDING',
        });
      }

      // Persist Stripe identifiers for refunds + reconciliation (PI id is the refund target).
      if (session.payment_intent) {
        await prisma.transaction.update({
          where: { id: transaction.id },
          data: {
            stripePaymentIntentId:
              typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent.id,
            stripeCheckoutSessionId: session.id,
          },
        });
      }

      // Reconcile what the processor ACTUALLY took against the uplift we
      // collected. The uplift is computed from a formula; the formula is only
      // right while the configured rates match the real Stripe pricing. If
      // Stripe pricing changes, or an international/AmEx card carries a higher
      // rate, the posted card price silently stops covering cost -- and the
      // shortfall lands on the party earning ~0.3% of the charge. Measure it
      // rather than trust it.
      try {
        const piId =
          typeof session.payment_intent === 'string'
            ? session.payment_intent
            : session.payment_intent?.id;
        if (piId) {
          const pi = await stripe.paymentIntents.retrieve(piId, {
            expand: ['latest_charge.balance_transaction'],
          });
          const bt = (pi as any)?.latest_charge?.balance_transaction;
          if (bt && typeof bt.fee === 'number') {
            const actualFee = bt.fee / 100; // Stripe reports fees in cents
            await prisma.transaction.update({
              where: { id: transaction.id },
              data: { processorFeeActual: actualFee },
            });

            const collected = Number(transaction.cardCostUplift ?? 0);
            // A few cents of drift is rounding. More than that means the
            // posted card price is under-covering on real traffic.
            if (collected > 0 && actualFee - collected > 0.05) {
              logger.error('[Payment] processor fee exceeded the collected uplift', {
                requestId: (req as any).id,
                eventId: event.id,
                transactionId: transaction.id,
                collectedUplift: collected,
                actualFee,
                shortfall: Number((actualFee - collected).toFixed(2)),
              });
            }
          }
        }
      } catch (feeErr: any) {
        // Never fail the webhook over reconciliation: the payment is good and
        // the promotion already happened. Log and move on.
        logger.warn('[Payment] could not reconcile the processor fee', {
          requestId: (req as any).id,
          eventId: event.id,
          transactionId: transaction.id,
          detail: feeErr?.message ?? String(feeErr),
        });
      }

      // 1. Redeem credits if applied
      if (Number(transaction.appliedCredits) > 0) {
        await CreditService.redeemCredits(transaction.neighborId, Number(transaction.appliedCredits), transaction.id);
      }

      // 2. Issue credits if in PLATFORM_CREDITS mode
      if (!transaction.discountWaived && transaction.discountMode === 'PLATFORM_CREDITS') {
        const isEligible = await CreditService.isSystemActivated();
        if (isEligible) {
          await CreditService.issueCredits(transaction.neighborId, Number(transaction.discountAmount), 'DISCOUNT', transaction.id);
        }
      }

      // 3. Handle Referral Bonuses
      await ReferralService.checkReferralBonuses(transaction.merchantId);

      // 3b. Pay the merchant and the nonprofit (Connect transfers).
      //
      // Flag-gated and OFF by default: the charge already succeeded and the
      // ledger is correct without this, so enabling it is a deliberate act
      // once Connect onboarding is live and both payees are payable.
      //
      // Deliberately does NOT fail the webhook. The payment is good and the
      // promotion to COMPLETED has already happened; making Stripe retry the
      // whole event because a transfer failed would re-run everything above
      // for no benefit. A failed or partial payout is recorded on the row and
      // alerted on, and transferService.payoutPending() re-attempts only the
      // legs that have no transfer id -- so nothing is lost and nothing is
      // ever paid twice.
      if (FeatureFlagService.isEnabled('enable_connect_payouts')) {
        try {
          const payout = await payoutTransaction(transaction.id);
          logger.info('[Payment] payout attempted after settlement', {
            requestId: (req as any).id,
            eventId: event.id,
            transactionId: transaction.id,
            payoutStatus: payout.status,
            merchantTransferId: payout.merchantTransferId,
            nonprofitTransferId: payout.nonprofitTransferId,
          });
        } catch (payoutErr: any) {
          // payoutTransaction throws only on PARTIAL, which it has already
          // recorded and alerted. Swallow it here so the webhook still acks.
          logger.error('[Payment] payout needs attention after settlement', {
            requestId: (req as any).id,
            eventId: event.id,
            transactionId: transaction.id,
            detail: payoutErr?.message ?? String(payoutErr),
            critical: payoutErr?.critical,
          });
        }
      } else {
        logger.info('[Payment] Connect payouts disabled; funds held on the platform account', {
          requestId: (req as any).id,
          transactionId: transaction.id,
          merchantNet: String(transaction.merchantNet),
          nonprofitShare: String(transaction.nonprofitShare),
        });
      }

      // 4. Send email notifications
      try {
        const fullTx = await prisma.transaction.findUnique({
          where: { id: transaction.id },
          include: {
            neighbor: { select: { email: true, firstName: true, lastName: true } },
            merchant: { select: { businessName: true, user: { select: { email: true, firstName: true } } } },
            nonprofit: { select: { orgName: true } },
            productService: { select: { name: true, cogs: true } },
          },
        });
        if (fullTx) {
          const fulfillment = fullTx.paymentMethod === 'QR' ? 'In-Store QR Pay' : 'Online Payment';
          const cogs = Number(fullTx.productService.cogs ?? 0);
          // What the neighbor was actually charged. NOT gross - discount: that is
          // only right in PRICE_REDUCTION mode. Waived and PLATFORM_CREDITS modes
          // charge full MSRP, so the old arithmetic understated the receipt.
          const customerPaid = neighborPaysFromTransaction(fullTx).toNumber();
          // Net profit is struck on the discounted revenue in every mode, since the
          // merchant/nonprofit/platform split never changes with the discount's
          // destination. Keep that independent of what the neighbor paid.
          const netProfit = (Number(fullTx.grossAmount) - Number(fullTx.discountAmount)) - cogs;
          // Merchant notification
          await sendMerchantOrderEmail({
            merchantEmail: fullTx.merchant.user.email,
            merchantName: fullTx.merchant.user.firstName ?? fullTx.merchant.businessName,
            businessName: fullTx.merchant.businessName,
            customerFirstName: fullTx.neighbor.firstName ?? 'A customer',
            customerLastName: fullTx.neighbor.lastName ?? '',
            customerEmail: fullTx.neighbor.email,
            paymentMethod: fullTx.paymentMethod,
            productName: fullTx.productService.name,
            quantity: 1,
            grossAmount: Number(fullTx.grossAmount),
            discountAmount: Number(fullTx.discountAmount),
            customerPaid,
            cogs,
            netProfit,
            nonprofitShare: Number(fullTx.nonprofitShare),
            nonprofitName: fullTx.nonprofit.orgName,
            platformFee: Number(fullTx.platformFee),
            merchantNet: Number(fullTx.merchantNet),
            fulfillmentMethod: fulfillment,
            transactionId: fullTx.id,
          });
          // Customer receipt
          await sendCustomerReceiptEmail({
            customerEmail: fullTx.neighbor.email,
            customerFirstName: fullTx.neighbor.firstName ?? 'there',
            merchantName: fullTx.merchant.businessName,
            productName: fullTx.productService.name,
            quantity: 1,
            grossAmount: Number(fullTx.grossAmount),
            discountAmount: Number(fullTx.discountAmount),
            customerPaid,
            nonprofitShare: Number(fullTx.nonprofitShare),
            nonprofitName: fullTx.nonprofit.orgName,
            platformFee: Number(fullTx.platformFee),
            transactionId: fullTx.id,
          });
        }
      } catch (emailErr) {
        logger.error('[Payment] receipt/notification email failed', {
          requestId: (req as any).id, eventId: event.id,
          transactionId: transaction.id,
          detail: String((emailErr as any)?.message ?? emailErr),
        });
      }
    }
  }

  } catch (err: any) {
    err.critical = 'WEBHOOK_FAILURE';
    err.criticalDetail = {
      eventId: event.id,
      eventType: event.type,
      transactionId: (event.data.object as any)?.metadata?.transactionId ?? '(none)',
    };
    throw err;
  }

  // Mark processed LAST — a thrown error above leaves the event unmarked so Stripe retries.
  await prisma.processedWebhookEvent.create({
    data: { eventId: event.id, eventType: event.type, source: 'payment' },
  }).catch((e) =>
    // Not fatal to this request, but it means Stripe will redeliver an event we
    // already handled. The idempotency check will catch the replay.
    logger.error('[Payment] failed to record processed webhook event', {
      requestId: (req as any).id, eventId: event.id, eventType: event.type,
      detail: String(e?.message ?? e),
    }),
  );

  res.json({ received: true });
};
