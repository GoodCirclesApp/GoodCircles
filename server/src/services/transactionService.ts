import { holdStock, CHECKOUT_HOLD_MINUTES } from './inventoryService';
import { prisma } from '../lib/prisma';
import { Decimal } from '@prisma/client/runtime/library';
import { GC_DISCOUNT_RATE, NONPROFIT_RATE, PLATFORM_RATE, roundCents } from '../lib/splitRates';
import { CreditService } from './creditService';
import { ReferralService } from './referralService';
import { createCheckoutSession, assertAccountReady } from './stripeService';
import { normalizePaymentMethod, settlesImmediately } from '../lib/paymentMethod';
import { cardPriceFromCashPrice, cardCostUplift as computeCardUplift, cardPriceWithTax } from '../lib/cardPricing';
import { DonationReceiptService } from './donationReceiptService';
import { DonorMilestoneService } from './donorMilestoneService';
import { CrmWebhookService } from './crmWebhookService';
import { TaxReportingService } from './taxReportingService';
import { logger } from '../utils/logger';
import { CdfiPackagingService } from './cdfiPackagingService';
import { LocalDollarGraphService, EdgeInput } from './localDollarGraphService';
import { computeTax, taxRateFor, isTaxClass, resolveTaxCity, type TaxClass } from '../lib/salesTax';



// Extract 2-letter US state abbreviation from a free-text address string
function extractStateFromAddress(address: string): string | null {
  const match = address.match(/\b(AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY)\b/);
  return match ? match[1] : null;
}

export const calculateDistribution = (
  grossAmount: number,
  cogsAmount: number,
  discountWaived: boolean,
  _isInternal: boolean, // internal/balance payment flag — retained for signature; no longer carries a fee
  discountMode: 'PRICE_REDUCTION' | 'PLATFORM_CREDITS' = 'PRICE_REDUCTION',
  creditsToApply: number = 0,
  // Sales tax inputs. Defaulted so every existing caller and test keeps its
  // current behaviour -- EXEMPT collects nothing -- and only callers that know
  // the product's class and the buyer's city start charging it.
  taxClass: TaxClass = 'EXEMPT',
  taxCity: string | null = null,
) => {
  // Quantize the inputs to whole cents up front so every derived amount is an exact
  // cent value and the parts sum without penny leakage.
  const msrp = roundCents(new Decimal(grossAmount));
  const cogs = roundCents(new Decimal(cogsAmount));

  // Consumer Discount (10% of MSRP), to whole cents.
  const discountAmount = roundCents(msrp.mul(new Decimal(GC_DISCOUNT_RATE)));

  // CONSERVATION MODEL:
  // The merchant / nonprofit / platform split is ALWAYS computed on the discounted
  // (effective) revenue, so their take is identical no matter what the neighbor does
  // with the 10% discount. The discount has exactly ONE destination, and that choice
  // only changes what the neighbor pays and where the 10% lands:
  //   - PRICE_REDUCTION (not waived): neighbor keeps it as a lower price.
  //   - waived:                       neighbor pays full MSRP; the 10% funds a community initiative.
  //   - PLATFORM_CREDITS (not waived): neighbor pays full MSRP; the 10% is returned as closed-loop credit.
  // This guarantees: distributed (merchantNet + nonprofitShare + platformProfitShare
  //   + waivedContribution + creditIssued) == the neighbor's pre-credit obligation, EXACTLY to the cent.
  const effectiveRevenue = msrp.sub(discountAmount); // exact cents

  // Net profit = effective revenue minus cost of goods sold. The 10/10/1 split is on net profit.
  const netProfit = effectiveRevenue.sub(cogs); // exact cents
  // Nonprofit and platform are each independently HALF_UP-rounded to the cent; the merchant
  // is the documented RESIDUAL party and absorbs the sub-cent remainder, so the three profit
  // shares sum EXACTLY to net profit (no penny created or lost).
  const nonprofitShare = roundCents(netProfit.mul(new Decimal(NONPROFIT_RATE)));
  const platformProfitShare = roundCents(netProfit.mul(new Decimal(PLATFORM_RATE)));
  const merchantProfitShare = netProfit.sub(nonprofitShare).sub(platformProfitShare);

  // merchantNet = COGS + merchant's residual profit share (always on the discounted base).
  const merchantNet = cogs.add(merchantProfitShare); // exact cents

  // Destination of the 10% discount — exactly one of these is non-zero.
  const keepsAsPriceReduction = !discountWaived && discountMode === 'PRICE_REDUCTION';
  const waivedContribution = discountWaived ? discountAmount : new Decimal(0);
  const creditIssued =
    (!discountWaived && discountMode === 'PLATFORM_CREDITS') ? discountAmount : new Decimal(0);

  // Neighbor pays the effective (discounted) price only when they keep the reduction;
  // otherwise they pay full MSRP and the 10% is routed (to an initiative or back as credit).
  let neighborPays = keepsAsPriceReduction ? effectiveRevenue : msrp;

  // Apply credits, CLAMPED to what this sale can actually absorb.
  //
  // This used to take creditsToApply at face value: neighborPays was floored at
  // zero, but appliedCredits kept the full requested figure. That value is
  // written to Transaction.appliedCredits and the webhook then calls
  // CreditService.redeemCredits with it -- so applying $50 of credits to a $20
  // purchase charged the neighbor $0, debited $50 of credits, and delivered $20
  // of value. $30 of a neighbor's earned credit was destroyed, silently, with
  // the ledger agreeing with itself the whole way.
  //
  // Credits are closed-loop value the neighbor earned, so never redeem more
  // than the sale consumes. A negative input is also refused: subtracting a
  // negative would raise what the neighbor pays AND hand back negative credit.
  const requestedCredits = roundCents(new Decimal(creditsToApply));
  const creditable = requestedCredits.lessThan(0) ? new Decimal(0) : requestedCredits;
  const appliedCredits = Decimal.min(creditable, neighborPays);
  neighborPays = neighborPays.sub(appliedCredits);

  // ── Runtime conservation tripwire ──────────────────────────────────────────
  // The invariant above is proven in transaction.test.ts, but tests only cover the
  // inputs they enumerate. This asserts it on EVERY real transaction, because the
  // failure mode it guards against is silent: a split that does not sum leaves the
  // platform short, the merchant over- or under-paid, or a charitable obligation
  // mis-stated — and nothing in the system would otherwise notice.
  //
  // Pre-credit obligation is what the neighbor owes before any platform credits are
  // applied; credits change what is collected, never how the sale is divided.
  const preCreditObligation = keepsAsPriceReduction ? effectiveRevenue : msrp;
  const distributed = merchantNet
    .add(nonprofitShare)
    .add(platformProfitShare)
    .add(waivedContribution)
    .add(creditIssued);

  if (!distributed.equals(preCreditObligation)) {
    const detail = {
      msrp: msrp.toString(),
      cogs: cogs.toString(),
      netProfit: netProfit.toString(),
      merchantNet: merchantNet.toString(),
      nonprofitShare: nonprofitShare.toString(),
      platformFee: platformProfitShare.toString(),
      waivedContribution: waivedContribution.toString(),
      creditIssued: creditIssued.toString(),
      distributed: distributed.toString(),
      preCreditObligation: preCreditObligation.toString(),
      difference: distributed.sub(preCreditObligation).toString(),
      discountWaived,
      discountMode,
    };
    // Loud, structured, and traceable. The throw reaches the central error handler,
    // which records it to ErrorLog (Admin Portal -> Error Monitor) with the request id.
    logger.error('[splitRates] CONSERVATION VIOLATION - transaction refused', detail);
    const violation: any = new Error(
      'Transaction refused: the computed split does not sum to the amount owed. ' +
      'This has been logged for investigation. No funds were moved.'
    );
    // Picked up by the central error handler, which pushes an alert. The pure
    // calculation stays pure -- it flags, it does not send.
    violation.critical = 'CONSERVATION_VIOLATION';
    violation.criticalDetail = detail;
    throw violation;
  }

  // ── Sales tax ──────────────────────────────────────────────────────────────
  // Computed AFTER the conservation tripwire above, and deliberately so: tax is
  // the state's money, not a share of the sale, and it must never appear in the
  // sum that the tripwire checks. If tax entered that sum, every taxed sale
  // would look like a conservation violation.
  //
  // The base is the pre-credit obligation -- the actual price of the goods. The
  // consumer discount reduces it, because that is a genuine price reduction by
  // the seller. Platform credits do not, because they are a way of paying
  // rather than a lower price, which is how store credit is normally treated.
  const taxableBase = preCreditObligation;
  const taxCollected = computeTax(taxableBase, taxClass, taxCity);
  const taxRate = taxRateFor(taxClass, taxCity);

  // What the buyer is actually billed for this sale: the goods, less credits,
  // plus the state's tax. The card price is grossed up over THIS figure, so the
  // card uplift also covers the processor's fee on the tax.
  const neighborTotalDue = neighborPays.add(taxCollected);

  return {
    msrp,
    cogs,
    profit: netProfit,
    neighborPays,
    neighborDiscount: discountAmount,
    nonprofitShare,
    platformFee: platformProfitShare,
    merchantNet,
    waivedContribution,
    creditIssued,
    appliedCredits,
    // Tax, kept separate from every distributed share.
    taxableBase,
    taxCollected,
    taxRate,
    taxClass,
    neighborTotalDue,
  };
};


interface ProcessTransactionParams {
  neighborId: string;
  merchantId: string;
  productServiceId: string;
  paymentMethod: string;
  nonprofitId: string;
  discountWaived: boolean;
  waivedToInitiativeId?: string;
  waivedToFundId?: string;
  discountMode?: 'PRICE_REDUCTION' | 'PLATFORM_CREDITS';
  creditsToApply?: number;
  amountOverride?: number; // Optional override for cancellation fees, etc.
  bookingId?: string; // Optional booking ID to link
  /** How many of the item. Omitted means one. */
  quantity?: number;
}

/** The most of one item a single order may hold. A typing slip, not a limit anyone should meet. */
export const MAX_ORDER_QUANTITY = 999;

/** A refusal the shopper can act on: carries a status so it is not reported as our failure. */
const refuse = (message: string, statusCode = 400) => Object.assign(new Error(message), { statusCode });

/**
 * Validate a requested quantity.
 *
 * Quantity was accepted by the basket, priced by the basket, and then dropped on
 * the way to the server, so three of something showed three prices and charged
 * one. Anything that is not a whole number from 1 up is refused rather than
 * corrected: guessing here means charging for something nobody asked for.
 */
export function parseQuantity(raw: unknown): number {
  if (raw === undefined || raw === null) return 1;
  const n = typeof raw === 'number' ? raw : Number.NaN;
  if (!Number.isInteger(n) || n < 1 || n > MAX_ORDER_QUANTITY) {
    throw refuse(`Please choose a whole number between 1 and ${MAX_ORDER_QUANTITY}.`);
  }
  return n;
}

export class TransactionService {
  static async processTransaction(params: ProcessTransactionParams) {
    const {
      neighborId,
      merchantId,
      productServiceId,
      paymentMethod,
      nonprofitId,
      discountWaived,
      waivedToInitiativeId,
      waivedToFundId,
      discountMode = 'PRICE_REDUCTION',
      creditsToApply = 0,
      amountOverride,
      bookingId
    } = params;
    const quantity = parseQuantity(params.quantity);

    const txResult = await prisma.$transaction(async (tx) => {
      // 1. Look up product and verify
      const product = await tx.productService.findUnique({
        where: { id: productServiceId },
        include: { merchant: true }
      });

      if (!product || !product.isActive) {
        throw refuse('This item is no longer available.', 409);
      }

      if (product.merchantId !== merchantId) {
        throw new Error('Product does not belong to the specified merchant');
      }

      // Eligibility gate, mirroring the nonprofit one below. A merchant who has
      // not been approved by review may not accept payment, no matter how the
      // sale was reached — a stale link, a cached page, or a direct API call.
      // This is the authoritative check: the storefront filters are for display
      // and cannot be the only thing standing between an unreviewed business
      // and a shopper's money.
      if (!product.merchant?.isVerified) {
        throw refuse(
          'MERCHANT_NOT_APPROVED: This business is still being reviewed and cannot ' +
          'accept payments yet. No charge was made.', 409
        );
      }

      const nonprofit = await tx.nonprofit.findUnique({
        where: { id: nonprofitId }
      });

      if (!nonprofit) {
        throw new Error('Nonprofit not found');
      }

      // Eligibility gate. A nonprofit that has lost good standing (IRS revocation
      // picked up by irsVerificationService, or manual de-verification) may not
      // earn NEW funds until it is reinstated. Shares it earned before the loss
      // are unaffected and are still paid in full — this blocks accrual only.
      // The consumer must elect another nonprofit to keep transacting.
      if (!nonprofit.isVerified) {
        throw refuse(
          'ELECTED_NONPROFIT_INELIGIBLE: This nonprofit is not currently eligible to ' +
          'receive funds. Please choose another nonprofit to continue.', 409
        );
      }

      // 2. Financial Breakdown (COGS + 89% Profit Model)
      // Normalize once, BEFORE any money is computed, so an unrecognised method
      // cannot reach the payment branches below and fall through as though
      // nothing was owed.
      //
      // Order matters: this used to sit after the split, which meant a bad
      // payment method surfaced as whatever the split complained about first --
      // once sales tax arrived, an invalid method started reporting a missing
      // business city. Validate the request, then compute the money.
      const settlementMethod = normalizePaymentMethod(paymentMethod);

      const distribution = calculateDistribution(
        // Price AND cost scale with the quantity. Scaling only the price would
        // count the cost of the second and third item as profit and pay the
        // nonprofit and the platform a share of the merchant's own outlay.
        amountOverride !== undefined ? amountOverride : new Decimal(product.price).mul(quantity).toNumber(),
        amountOverride !== undefined ? 0 : new Decimal(product.cogs).mul(quantity).toNumber(), // Assume 0 COGS for fees
        discountWaived,
        paymentMethod === 'INTERNAL',
        discountMode,
        creditsToApply,
        // Sales tax. The class travels on the product; a value the database does
        // not recognise falls back to STANDARD rather than to no tax, because
        // Mississippi's default is taxable and under-collecting is the
        // platform's liability.
        //
        // A cancellation fee (amountOverride) is not a sale of goods, so it is
        // not taxed here. Whether a cancellation fee is taxable in Mississippi
        // is a question for an accountant; charging nothing is the reading that
        // does not over-collect from a buyer.
        amountOverride !== undefined
          ? 'EXEMPT'
          : (isTaxClass(product.taxClass) ? product.taxClass : 'STANDARD'),
        // Origin sourcing: the seller's location. Jackson and Tupelo are both
        // inside this corridor and both charge above the state rate, so the city
        // is refused rather than assumed when it is missing -- under-collecting
        // is the platform's liability and is found by an auditor, not by a test.
        // An EXEMPT sale needs no jurisdiction, so it is not blocked by a
        // missing address.
        amountOverride !== undefined
          ? null
          : resolveTaxCity(product.merchant?.physicalCity, product.merchant?.businessName),
      );

      const {
        grossAmount,
        neighborDiscount,
        nonprofitShare,
        platformFee,
        merchantNet,
        neighborPays,
        appliedCredits
      } = {
        grossAmount: distribution.msrp,
        neighborDiscount: distribution.neighborDiscount,
        nonprofitShare: distribution.nonprofitShare,
        platformFee: distribution.platformFee,
        merchantNet: distribution.merchantNet,
        neighborPays: distribution.neighborPays,
        appliedCredits: distribution.appliedCredits
      };


      const settledNow = settlesImmediately(settlementMethod, neighborPays);

      // Dual pricing. neighborPays is the CASH price and the whole split is
      // computed on it. A card sale is charged the higher card price, which
      // covers the processor exactly, so choosing a card costs the merchant,
      // the nonprofit and the platform nothing. The uplift is pass-through:
      // never revenue, never split, and deliberately NOT added to
      // neighborPays, which the conservation tripwire checks against the split.
      const isDeferredCard = settlementMethod === 'STRIPE' && !settledNow;

      // Sales tax is charged to the buyer whatever they pay with. It is the
      // state's money: never in the split, never in neighborPays, never in the
      // conservation sum.
      //
      // The card uplift is part of taxable gross proceeds, so a card sale and a
      // cash sale do not owe the same tax — the card buyer is buying at a higher
      // price. That makes the card case circular (the uplift is grossed up over
      // a total that includes tax on the uplift), so it is solved rather than
      // sequenced. See cardPriceWithTax.
      let taxCollected: Decimal;
      let uplift: Decimal;
      let amountCharged: Decimal;

      if (isDeferredCard) {
        const solved = cardPriceWithTax(neighborPays, distribution.taxRate);
        taxCollected = solved.tax;
        uplift = solved.uplift;
        amountCharged = solved.amountCharged;
      } else {
        // Cash in person: no uplift exists, so gross proceeds are the cash price
        // and the tax is the plain cash-basis figure from the split.
        taxCollected = distribution.taxCollected;
        uplift = new Decimal(0);
        amountCharged = neighborPays.add(taxCollected);
      }

      // 3. Create Transaction Record (with consumer state for CCV audit log)
      const neighborUser = await tx.user.findUnique({
        where: { id: neighborId },
        select: { address: true },
      });
      const consumerState = neighborUser?.address
        ? extractStateFromAddress(neighborUser.address)
        : null;

      const transaction = await tx.transaction.create({
        data: {
          neighborId,
          merchantId,
          productServiceId,
          nonprofitId,
          quantity,
          grossAmount,
          discountAmount: neighborDiscount,
          nonprofitShare,
          platformFee,
          merchantNet,
          // Sales tax, recorded as charged. The rate and class are stored
          // alongside the amount because a filing has to reflect the rate in
          // force on the day of the sale, and rates change.
          taxCollected,
          taxRate: distribution.taxRate,
          taxClass: distribution.taxClass,
          paymentMethod,
          discountWaived,
          waivedToInitiativeId: discountWaived ? waivedToInitiativeId : null,
          waivedToFundId: discountWaived ? waivedToFundId : null,
          discountMode,
          appliedCredits,
          consumerState,
          // Settlement decides the status; it is NOT unconditionally COMPLETED.
          //
          // It used to be. Combined with 'CARD' matching neither payment branch
          // below, that meant an online card order was written as paid, emailed
          // to the merchant as an order, and counted toward the nonprofit's
          // share -- without a payment ever being attempted.
          //
          // INTERNAL settles inside this DB transaction, and a zero balance due
          // is settled by definition. STRIPE is deferred: PENDING until
          // checkout.session.completed promotes it. PENDING rows are excluded
          // from every financial aggregate, so an abandoned checkout costs
          // nothing and overstates nothing.
          status: settledNow ? 'COMPLETED' : 'PENDING',
          completedAt: settledNow ? new Date() : null,
          neighborPays,
          amountCharged,
          cardCostUplift: uplift,
        }
      });

      let stripeUrl: string | undefined;
      // A cancellation fee or a booked service takes nothing off a shelf.
      const takesStock = amountOverride === undefined && product.type === 'PRODUCT';

      // 4. Handle Payment Processing
      // INTERNAL settlement -- moving a balance the platform held for the
      // member -- was removed with the custodial wallet on 22 December 2026.
      // normalizePaymentMethod now refuses BALANCE, WALLET and INTERNAL before
      // anything reaches here, so STRIPE is the only path a sale can take.
      if (settlementMethod === 'STRIPE') {
        // Card settlement does NOT credit internal wallets. The webhook promotes
        // the transaction to COMPLETED and transferService pays the merchant and
        // the nonprofit by Stripe transfer. An earlier comment here described a
        // wallet-crediting design that was never built, which read as a gap in
        // the money path when there is none.
        // Only create a session if neighborPays > 0.
        if (neighborPays.greaterThan(0)) {
          if (!product.merchant.stripeAccountId) {
            throw refuse('This business has not finished setting up payments yet, so it cannot take orders. You have not been charged.', 409);
          }
          if (!nonprofit.stripeAccountId) {
            throw refuse('The nonprofit you chose has not finished setting up payments yet. Please choose another cause to continue. You have not been charged.', 409);
          }

          // An id only proves onboarding was STARTED. Confirm with Stripe that
          // both payees can receive and pay out, or the charge succeeds and the
          // transfer to them later fails, stranding funds on the platform
          // balance against a ledger row that says they were paid.
          await assertAccountReady(product.merchant.stripeAccountId, 'merchant');
          await assertAccountReady(nonprofit.stripeAccountId, 'nonprofit');

          // Set the units aside before the shopper is sent to pay. After the
          // checks above so the product row is locked as briefly as possible;
          // inside this transaction so a failure below puts them straight back.
          if (takesStock) await holdStock(tx, product, transaction.id, quantity);

          const session = await createCheckoutSession({
            // The CARD price, not the cash price. Charging the cash price left
            // the platform paying ~2.9% + 30c out of a 1%-of-net-profit share.
            amount: Math.round(amountCharged.toNumber() * 100), // Stripe expects cents
            currency: 'usd',
            description: quantity > 1 ? `${product.name} × ${quantity}` : product.name,
            merchantAccountId: product.merchant.stripeAccountId,
            nonprofitAccountId: nonprofit.stripeAccountId,
            metadata: {
              transactionId: transaction.id,
              neighborId,
              bookingId: bookingId || null,
              // Read back by the webhook for the receipt and the merchant's order email.
              quantity: String(quantity),
            },
            successUrl: `${process.env.APP_URL}/checkout/success?session_id={CHECKOUT_SESSION_ID}`,
            cancelUrl: `${process.env.APP_URL}/checkout/cancel?order=${transaction.id}`,
            // An open payment page holds stock, so it cannot stay open all day.
            ...(takesStock && product.trackStock ? { expiresInMinutes: CHECKOUT_HOLD_MINUTES } : {}),
          });
          stripeUrl = session.url || undefined;
          // Persist the Stripe session id for refunds + reconciliation (PI/charge set in the webhook).
          await tx.transaction.update({
            where: { id: transaction.id },
            data: { stripeCheckoutSessionId: session.id },
          });
        } else {
          if (takesStock) await holdStock(tx, product, transaction.id, quantity);
          // If neighbor pays 0 (due to credits), we can mark it as paid immediately
          logger.info('[Transaction] paid in full via platform credits', {
            transactionId: transaction.id,
            appliedCredits: appliedCredits.toString(),
          });
        }
      }

      // 4b. Handle Credit Redemption (only when payment is settled immediately)
      // Only settled sales redeem credits here. For a deferred card sale the
      // webhook redeems them after payment, so doing it now would debit the
      // neighbor for a checkout they may abandon.
      if (settledNow) {
        if (appliedCredits.greaterThan(0)) {
          await CreditService.redeemCredits(neighborId, appliedCredits.toNumber(), transaction.id, tx);
        }
        // 4d. Handle Referral Bonuses
        await ReferralService.checkReferralBonuses(merchantId, tx);
      }

      // 4e. Handle Merchant-to-Merchant (M2M) Obligation Tracking
      const consumer = await tx.user.findUnique({ where: { id: neighborId } });
      if (consumer?.role === 'MERCHANT') {
        const consumerMerchant = await tx.merchant.findUnique({ where: { userId: neighborId } });
        if (consumerMerchant) {
          await tx.merchantObligation.create({
            data: {
              debtorMerchantId: consumerMerchant.id,
              creditorMerchantId: merchantId,
              amount: merchantNet,
              transactionId: transaction.id
            }
          });
        }
      }

      // 5. Update Community Initiative or Fund if discount waived
      if (discountWaived) {
        const waivedAmount = neighborDiscount;
        if (waivedToInitiativeId) {
          await tx.communityInitiative.update({
            where: { id: waivedToInitiativeId },
            data: {
              currentFunding: { increment: waivedAmount }
            }
          });
        } else if (waivedToFundId) {
          // Use CommunityFundService logic within the same transaction if possible
          // For simplicity, let's just create the contribution and update the fund directly here
          await tx.fundContribution.create({
            data: {
              userId: neighborId,
              fundId: waivedToFundId,
              amount: waivedAmount,
              source: 'waived_discount'
            }
          });
          await tx.communityFund.update({
            where: { id: waivedToFundId },
            data: {
              totalCapital: { increment: waivedAmount }
            }
          });
        }
      }

      // Build the Local Dollar Graph edge from the TRUE settlement snapshot. Written
      // post-commit (below) so a graph-write issue can never roll back the sale.
      const ldg: EdgeInput = {
        transactionId: transaction.id,
        occurredAt: transaction.createdAt,
        source: 'settlement',
        neighborId,
        consumerState,
        merchantId,
        merchantType: product.merchant.businessType,
        productCategory: product.category,
        censusTractId: product.merchant.censusTractId,
        isQIA: product.merchant.isQualifiedInvestmentArea,
        regionId: product.merchant.regionId,
        nonprofitId,
        nonprofitName: nonprofit.orgName,
        nonprofitEin: nonprofit.ein,
        waivedToInitiativeId: discountWaived ? (waivedToInitiativeId ?? null) : null,
        waivedToFundId: discountWaived ? (waivedToFundId ?? null) : null,
        grossAmount: distribution.msrp,
        discountAmount: distribution.neighborDiscount,
        cogs: distribution.cogs,
        merchantNet: distribution.merchantNet,
        nonprofitShare: distribution.nonprofitShare,
        platformFee: distribution.platformFee,
        waivedContribution: distribution.waivedContribution,
        creditIssued: distribution.creditIssued,
        paymentMethod,
        discountWaived,
        discountMode,
      };

      return {
        transaction,
        stripeUrl,
        ldg,
        breakdown: {
          grossAmount,
          neighborDiscount,
          neighborPays,
          nonprofitShare,
          platformFee,
          merchantNet,
          totalNeighborCost: neighborPays
        }
      };
    }, { timeout: 20_000, maxWait: 10_000 }) as { transaction: any; stripeUrl: string | undefined; ldg: EdgeInput; breakdown: any };

    // Local Dollar Graph: persist the dollar's full path (best-effort, idempotent).
    LocalDollarGraphService.record(txResult.ldg);

    // Post-commit compliance tracking (non-blocking)
    const { transaction: committedTx, breakdown } = txResult;
    TaxReportingService.trackTransaction(
      committedTx.merchantId,
      Number(committedTx.grossAmount)
    ).catch(() => {});
    CdfiPackagingService.evaluateMerchantForPackaging(committedTx.merchantId).catch(() => {});
    if (committedTx.paymentMethod === 'INTERNAL' || breakdown.neighborPays.equals(0)) {
      DonationReceiptService.createForTransaction(committedTx.id).catch(() => {});

      // Non-blocking: check donor milestones and fire CRM webhook
      DonorMilestoneService.checkAndFire(committedTx.neighborId, committedTx.nonprofitId).catch(() => {});
      CrmWebhookService.fire(committedTx.nonprofitId, 'donation.received', {
        transactionId: committedTx.id,
        neighborId: committedTx.neighborId,
        donationAmount: Number(breakdown.nonprofitShare),
      }).catch(() => {});
    }

    return txResult;
  }
}
