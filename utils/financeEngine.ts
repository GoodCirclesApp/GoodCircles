
import { CartItem, OrderAccounting, FiscalPolicy, User } from '../types';
import {
  CARD_PROCESSING_FEE,
  MERCHANT_PROFIT_RATE
} from '../constants';

// Added getEffectiveRates function to handle category-specific overrides
export const getEffectiveRates = (category: string, policy: FiscalPolicy) => {
  const overrides = policy.categoryOverrides?.[category];
  return {
    discountRate: overrides?.discountRate ?? policy.discountRate,
    donationRate: overrides?.donationRate ?? policy.donationRate,
    platformFeeRate: overrides?.platformFeeRate ?? policy.platformFeeRate
  };
};

/**
 * Recovers the cost a server-sent donation figure implies, for the cart.
 * donation = donationRate x (discountedPrice - cost), so
 * cost = discountedPrice - donation / donationRate.
 */
function effectiveCogsFromDonation(
  product: { price: number; splitPreview?: { toYourNonprofit: number }; projectedSavings?: { nonprofitContribution: number } },
  rates: { discountRate: number; donationRate: number },
): number {
  const donation = product.splitPreview?.toYourNonprofit
    ?? product.projectedSavings?.nonprofitContribution;
  if (donation === undefined || rates.donationRate <= 0) return 0;
  const discountedPrice = product.price * (1 - rates.discountRate);
  return Math.max(0, discountedPrice - donation / rates.donationRate);
}

export const calculateItemAccounting = (
  productPrice: number,
  category: string,
  quantity: number,
  policy: FiscalPolicy,
  productCogs: number,
  applyDiscount: boolean = true
) => {
  const rates = getEffectiveRates(category, policy);
  // Net profit is based on effective revenue: discounted price in PRICE_REDUCTION mode,
  // full MSRP in PLATFORM_CREDITS mode or when discount is waived.
  const salePrice = applyDiscount ? productPrice * (1 - rates.discountRate) : productPrice;
  const netProfitPerUnit = salePrice - productCogs;
  const totalNetProfit = netProfitPerUnit * quantity;

  const donation = totalNetProfit * rates.donationRate;
  const platformFee = totalNetProfit * rates.platformFeeRate;

  return {
    salePrice,
    totalGrossProfit: totalNetProfit,
    donation,
    platformFee,
    totalCogs: productCogs * quantity
  };
};

export const calculateOrderTotals = (
  cart: CartItem[], 
  paymentMethod: 'CASH' | 'CARD' | 'BALANCE',
  policy: FiscalPolicy,
  isDiscountWaived: boolean = false,
  discountMode: 'PRICE_REDUCTION' | 'PLATFORM_CREDITS' = 'PRICE_REDUCTION',
  appliedCredits: number = 0
) => {
  let totalMsrp = 0;
  let totalDiscount = 0;
  let totalGrossProfit = 0;
  let totalDonation = 0;
  let totalPlatformFee = 0;
  let totalCogs = 0;

  // The merchant/nonprofit/platform split is ALWAYS computed on the discounted (effective)
  // revenue, mirroring the canonical calculateDistribution: the three shares are identical
  // whether the neighbor keeps the discount, waives it, or takes it as credit. Only what the
  // neighbor PAYS (subtotal, below) and the destination of the 10% differ between modes.
  cart.forEach(item => {
    // The cart's figures need the cost, and the marketplace no longer sends it:
    // it was going to every shopper in plain JSON. Where it is absent, the cost
    // is derived from the donation figure the server DOES send, since the
    // donation is ten percent of (discounted price - cost).
    //
    // Worth being clear about what that means: because the donation is
    // published per item, the cost is recoverable by arithmetic whatever this
    // client does. Removing the raw field stops it being handed over directly;
    // it does not make the cost unknowable while a per-item donation is shown.
    // Closing that properly is a decision about what the product displays, not
    // a thing code can fix. The server remains the authority either way -- it
    // recomputes every split at checkout and never trusts these numbers.
    const itemCogs = item.product.cogs
      ?? effectiveCogsFromDonation(item.product, getEffectiveRates(item.product.category, policy));

    const acc = calculateItemAccounting(
      item.product.price,
      item.product.category,
      item.quantity,
      policy,
      itemCogs,
      true // split basis is always the discounted revenue
    );
    totalMsrp += item.product.price * item.quantity;

    const rates = getEffectiveRates(item.product.category, policy);
    totalDiscount += (item.product.price * rates.discountRate) * item.quantity;

    totalGrossProfit += acc.totalGrossProfit;
    totalDonation += acc.donation;
    totalPlatformFee += acc.platformFee;
    totalCogs += acc.totalCogs;
  });

  // If discount mode is PLATFORM_CREDITS, user pays full price (no immediate discount)
  const effectiveDiscount = (isDiscountWaived || discountMode === 'PLATFORM_CREDITS') ? 0 : totalDiscount;
  const subtotal = totalMsrp - effectiveDiscount;
  const tax = subtotal * policy.taxRate;
  
  const cardFee = paymentMethod === 'CARD' ? subtotal * CARD_PROCESSING_FEE : 0;

  // Paying by cash or balance avoids the card processing fee entirely (balance payments are free).
  const feesSaved = (paymentMethod === 'CASH' || paymentMethod === 'BALANCE')
    ? subtotal * CARD_PROCESSING_FEE
    : 0;

  // Total paid is subtotal + tax + card fee - applied credits
  const totalPaid = Math.max(0, subtotal + tax + cardFee - appliedCredits);

  const accounting: OrderAccounting = {
    grossProfit: totalGrossProfit,
    // The 10% nonprofit donation is always 10% of net profit (computed per-item on the correct
    // effective revenue for the mode). When the discount is waived, the foregone 10% does NOT
    // add to this nonprofit donation — it is a separate contribution to the elected initiative,
    // tracked in waivedDiscountAmount and routed to the initiative's nonprofit at settlement.
    donationAmount: totalDonation,
    platformFee: totalPlatformFee,
    // merchantNet = COGS + 89% of net profit. Using totalCogs + totalGrossProfit * 0.89
    // is correct in all discount modes (PRICE_REDUCTION, PLATFORM_CREDITS, waived) because
    // totalGrossProfit is already computed on the correct effective revenue for each mode.
    merchantNet: totalCogs + totalGrossProfit * MERCHANT_PROFIT_RATE,
    totalCogs: totalCogs,
    feesSaved: feesSaved,
    appliedCredits: appliedCredits,
    waivedDiscountAmount: isDiscountWaived ? totalDiscount : 0
  };

  return {
    totalMsrp,
    totalDiscount: effectiveDiscount,
    subtotal,
    tax,
    cardFee,
    totalPaid,
    accounting,
    discountMode,
    appliedCredits
  };
};
