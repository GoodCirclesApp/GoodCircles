import { Decimal } from '@prisma/client/runtime/library';

// ─────────────────────────────────────────────────────────────────────────────
// Dual pricing: the cash price and the card price.
//
// Good Circles posts TWO prices. The cash price is the real price and the one
// the whole split is computed on. The card price is higher by exactly enough to
// cover what the card network takes, so that choosing a card costs the platform,
// the merchant and the nonprofit nothing.
//
// This is dual pricing, NOT a surcharge, and the distinction is legal rather
// than cosmetic. A surcharge is an add-on at the till: capped at the lesser of
// cost-of-acceptance or 3% under the card-network rules, barred on debit and
// prepaid cards by federal law, requires 30-day network registration, and is
// banned outright in CT, MA and PR (CO and OK cap it at 2%). Two posted prices
// carry none of those restrictions and are lawful in all 50 states. So the card
// price must be PRESENTED as a price, never itemized as a fee added on.
//
// WHY THE GROSS-UP, NOT cash x 2.9% + 30c:
// The processor takes its cut of the amount actually charged, so adding the fee
// to the cash price still leaves a shortfall -- the fee applies to the uplift
// too. To net exactly `cash`, solve  charge - (charge*pct + fixed) = cash:
//
//     charge = (cash + fixed) / (1 - pct)
//
// On a $45.00 cash price: the naive figure is $46.61, which nets $44.96 and
// leaves the platform 4c short on every sale. The gross-up is $46.65, which
// nets $45.00 exactly.
//
// The uplift is PASS-THROUGH. It is not revenue and is never split: it is
// collected, the processor takes it, and the platform is left whole. It must be
// excluded from every revenue figure and every nonprofit obligation.
// ─────────────────────────────────────────────────────────────────────────────

/** Processor rates. Overridable because Stripe pricing is negotiable and changes. */
export const CARD_RATE_PCT = Number(process.env.CARD_RATE_PCT ?? 0.029);
export const CARD_RATE_FIXED = Number(process.env.CARD_RATE_FIXED ?? 0.30);

const ROUND_UP = 0; // Decimal.Rounding literal for ROUND_UP (away from zero)
const ROUND_HALF_UP = 4;

if (!(CARD_RATE_PCT >= 0 && CARD_RATE_PCT < 1)) {
  throw new Error('[cardPricing] CARD_RATE_PCT must be >= 0 and < 1');
}
if (!(CARD_RATE_FIXED >= 0)) {
  throw new Error('[cardPricing] CARD_RATE_FIXED must be >= 0');
}

/**
 * The card price for a given cash price.
 *
 * Rounded UP to the cent. A half-up rounding here would under-collect by a
 * fraction of a cent on roughly half of all sales, and the shortfall lands on
 * the platform -- which earns about 0.3% of the charge and cannot absorb it.
 * Rounding up costs the neighbor at most one cent.
 *
 * The 30c component is PER CHARGE, so this must be applied to the amount that
 * will be charged as a single payment, never per line item. Grossing up each
 * item of a three-item cart separately would collect 90c of fixed fees where
 * the processor charges 30c.
 */
export function cardPriceFromCashPrice(cashPrice: Decimal | number | string): Decimal {
  const cash = new Decimal(cashPrice as any);
  if (cash.lessThanOrEqualTo(0)) return new Decimal(0);

  const gross = cash.add(new Decimal(CARD_RATE_FIXED)).div(new Decimal(1).sub(new Decimal(CARD_RATE_PCT)));
  return gross.toDecimalPlaces(2, ROUND_UP);
}

/** What choosing a card adds. Always >= 0. Pass-through, never revenue. */
export function cardCostUplift(cashPrice: Decimal | number | string): Decimal {
  const cash = new Decimal(cashPrice as any);
  if (cash.lessThanOrEqualTo(0)) return new Decimal(0);
  return cardPriceFromCashPrice(cash).sub(cash);
}

/**
 * What the processor is expected to deduct from the card price. Useful for
 * reconciliation: expected uplift minus expected fee should be ~0, never
 * materially negative.
 */
export function expectedProcessorFee(cardPrice: Decimal | number | string): Decimal {
  const charge = new Decimal(cardPrice as any);
  if (charge.lessThanOrEqualTo(0)) return new Decimal(0);
  return charge
    .mul(new Decimal(CARD_RATE_PCT))
    .add(new Decimal(CARD_RATE_FIXED))
    .toDecimalPlaces(2, ROUND_HALF_UP);
}

/** Both posted prices plus the saving, for display. */
export function dualPrice(cashPrice: Decimal | number | string) {
  const cash = new Decimal(cashPrice as any);
  const card = cardPriceFromCashPrice(cash);
  return {
    cashPrice: cash.toDecimalPlaces(2, ROUND_HALF_UP),
    cardPrice: card,
    cardCostUplift: card.sub(cash),
    /** What the neighbor saves by not using a card -- the cash/QR story. */
    savingByPayingCash: card.sub(cash),
  };
}
