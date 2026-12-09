import { Decimal } from '@prisma/client/runtime/library';
import { calculateDistribution } from './transactionService';
import { cardPriceFromCashPrice, cardCostUplift } from '../lib/cardPricing';

export interface CartItem {
  id: string;
  price: number;
  cogs: number;
  quantity: number;
  name: string;
}

export class PricingService {
  static calculateBreakdown(
    items: CartItem[],
    paymentMethod: 'CARD' | 'INTERNAL',
    discountWaived: boolean,
    discountMode: 'PRICE_REDUCTION' | 'PLATFORM_CREDITS' = 'PRICE_REDUCTION',
    creditsToApply: number = 0
  ) {
    let subtotal = new Decimal(0);
    let discountTotal = new Decimal(0);
    let nonprofitTotal = new Decimal(0);
    let platformFeeTotal = new Decimal(0);
    let merchantNetTotal = new Decimal(0);
    let neighborPaysTotal = new Decimal(0);
    let appliedCreditsTotal = new Decimal(0);

    items.forEach(item => {
      const dist = calculateDistribution(
        item.price * item.quantity,
        item.cogs * item.quantity,
        discountWaived,
        paymentMethod === 'INTERNAL',
        discountMode,
        creditsToApply / items.length // Distribute credits across items for breakdown
      );

      subtotal = subtotal.add(dist.msrp);
      discountTotal = discountTotal.add(dist.neighborDiscount);
      nonprofitTotal = nonprofitTotal.add(dist.nonprofitShare);
      platformFeeTotal = platformFeeTotal.add(dist.platformFee);
      merchantNetTotal = merchantNetTotal.add(dist.merchantNet);
      neighborPaysTotal = neighborPaysTotal.add(dist.neighborPays);
      appliedCreditsTotal = appliedCreditsTotal.add(dist.appliedCredits);
    });

    // ── Dual pricing ────────────────────────────────────────────────────────
    // neighborPaysTotal is the CASH price, and the entire merchant / nonprofit
    // / platform split is computed on it. The card price is higher by exactly
    // enough to cover what the processor takes, so paying by card costs the
    // merchant, the nonprofit and the platform nothing.
    //
    // Two corrections here. The old figure was `total * 2.9% + $0.30`, which
    // under-collects because the processor also takes its cut of the uplift --
    // see lib/cardPricing.ts. And it was computed per cart total, which is
    // right: the 30c is per CHARGE, so it must never be applied per line item.
    //
    // The uplift is pass-through, not revenue. It is never split and must stay
    // out of every revenue figure and nonprofit obligation.
    const cardPriceTotal = cardPriceFromCashPrice(neighborPaysTotal);
    const upliftIfCardUsed = cardCostUplift(neighborPaysTotal);

    const processingFeeTotal = paymentMethod === 'CARD' ? upliftIfCardUsed : new Decimal(0);
    const consumerTotal = paymentMethod === 'CARD' ? cardPriceTotal : neighborPaysTotal;

    // Paying cash/QR avoids the uplift entirely -- this is the saving to show.
    const savingsVsCard = paymentMethod === 'INTERNAL' ? upliftIfCardUsed : new Decimal(0);

    return {
      items,
      subtotal,
      discount_total: discountTotal,
      nonprofit_total: nonprofitTotal,
      platform_fee_total: platformFeeTotal,
      processing_fee_total: processingFeeTotal,
      consumer_total: consumerTotal,
      // Both posted prices, so the UI can show them side by side rather than
      // itemizing a fee (dual pricing, not a surcharge -- see lib/cardPricing.ts).
      cash_price_total: neighborPaysTotal,
      card_price_total: cardPriceTotal,
      card_cost_uplift: upliftIfCardUsed,
      merchant_net_total: merchantNetTotal,
      savings_vs_card: savingsVsCard,
      applied_credits_total: appliedCreditsTotal,
      paymentMethod,
      discountWaived,
      discountMode
    };
  }
}
