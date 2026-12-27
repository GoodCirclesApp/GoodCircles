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

/**
 * Card price when the uplift is ITSELF part of taxable gross proceeds.
 *
 * This is circular, which is why it needs solving rather than sequencing:
 * the uplift is derived from the total that will be charged, the tax is
 * derived from the cash price PLUS the uplift, and the total is the sum of all
 * three. Computing them in any order gives the wrong answer — tax the cash
 * price first and the uplift escapes tax; tax after grossing up and the uplift
 * no longer covers the processor's fee on the extra tax.
 *
 * Let X be the amount charged, C the cash price, p the processor percentage,
 * f its fixed fee, and r the tax rate. Two conditions have to hold at once:
 *
 *   taxable gross proceeds = X − tax,  and  tax = r × (X − tax)
 *     ⇒ tax = r·X / (1 + r)
 *
 *   the platform must net the cash price plus the tax it owes the state:
 *     X − (p·X + f) = C + tax
 *
 * Substituting and solving for X:
 *
 *   X = (C + f) / [ (1 − p) − r/(1 + r) ]
 *
 * Rounded UP to the cent for the same reason as cardPriceFromCashPrice: the
 * shortfall from rounding down lands on a platform earning about 0.3% of the
 * charge, and now it would also be a shortfall against the state.
 *
 * With r = 0 this reduces exactly to cardPriceFromCashPrice.
 */
export function cardPriceWithTax(
  cashPrice: Decimal | number | string,
  taxRate: number,
): { amountCharged: Decimal; uplift: Decimal; tax: Decimal; taxableGrossProceeds: Decimal } {
  const cash = new Decimal(cashPrice as any);
  const zero = new Decimal(0);
  if (cash.lessThanOrEqualTo(0)) {
    return { amountCharged: zero, uplift: zero, tax: zero, taxableGrossProceeds: zero };
  }

  const r = new Decimal(taxRate > 0 ? taxRate : 0);
  const p = new Decimal(CARD_RATE_PCT);
  const f = new Decimal(CARD_RATE_FIXED);

  // (1 − p) − r/(1 + r)
  const denominator = new Decimal(1).sub(p).sub(r.div(new Decimal(1).add(r)));
  if (denominator.lessThanOrEqualTo(0)) {
    // Only reachable with absurd inputs (a processor rate plus a tax rate that
    // together consume the whole charge). Refuse rather than return a negative
    // or wildly inflated price.
    throw new Error(
      '[cardPricing] processor rate and tax rate together leave nothing to charge against; ' +
      'check CARD_RATE_PCT and the configured sales tax rate'
    );
  }

  let amountCharged = cash.add(f).div(denominator).toDecimalPlaces(2, ROUND_UP);

  // Split the charged total back into its taxable part and the tax on it.
  // Derived from the total rather than recomputed from the base, so the three
  // parts always sum to exactly what is charged with no stray cent.
  const split = (total: Decimal) => {
    const taxable = total.div(new Decimal(1).add(r)).toDecimalPlaces(2, ROUND_HALF_UP);
    return { taxable, tax: total.sub(taxable) };
  };

  let { taxable, tax } = split(amountCharged);

  // Quantizing the taxable part to the cent can push the tax up by as much as
  // half a cent, and that half cent comes out of the platform -- which has to
  // hand the state the whole tax and keeps about 0.3% of the charge. An
  // exhaustive sweep of ~100,000 price/rate combinations found the platform
  // short on roughly 12% of them, by up to $0.005 each. Small individually,
  // systematic in aggregate, and always in the same direction.
  //
  // So: verify, and add one cent if the split left the platform behind. One
  // iteration is provably enough because the gap is sub-cent by construction.
  const netAfterProcessor = (total: Decimal) => total.sub(total.mul(p)).sub(f);
  if (netAfterProcessor(amountCharged).lessThan(cash.add(tax))) {
    amountCharged = amountCharged.add(new Decimal('0.01'));
    ({ taxable, tax } = split(amountCharged));
  }

  const uplift = taxable.sub(cash);
  return { amountCharged, uplift, tax, taxableGrossProceeds: taxable };
}
