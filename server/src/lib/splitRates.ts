import { Decimal } from '@prisma/client/runtime/library';

// ─────────────────────────────────────────────────────────────────────────────
// Single source of truth for the Good Circles money split.
//
// The consumer discount is 10% of MSRP. The merchant / nonprofit / platform split
// is computed on NET PROFIT (effective revenue − COGS):
//   nonprofit 10%  ·  platform 1%  ·  merchant 89%.
//
// Every production split site (transactionService.calculateDistribution and the
// display/preview/seed helpers) MUST import these constants instead of inlining
// 0.10 / 0.01 / 0.89 literals, so the rates can never drift apart again.
// (Replaces the dead legacy 79/10/11 model that used to live in stripeService.)
// ─────────────────────────────────────────────────────────────────────────────

export const GC_DISCOUNT_RATE = 0.10;   // consumer discount, of MSRP
export const NONPROFIT_RATE = 0.10;     // of net profit
export const PLATFORM_RATE = 0.01;      // of net profit
export const MERCHANT_PROFIT_RATE = 0.89; // of net profit

// Load-time guard: the three profit shares must total exactly 100%. If anyone edits
// a rate and breaks conservation, the server fails fast instead of silently leaking.
if (Math.abs(NONPROFIT_RATE + PLATFORM_RATE + MERCHANT_PROFIT_RATE - 1) > 1e-9) {
  throw new Error('[splitRates] NONPROFIT_RATE + PLATFORM_RATE + MERCHANT_PROFIT_RATE must equal 1');
}

// Cent precision + rounding policy. decimal.js ROUND_HALF_UP = 4 — the conventional
// money rounding mode, and it matches the existing Math.round on the Stripe charge.
export const CENTS_DP = 2;
const ROUND_HALF_UP = 4; // Decimal.Rounding literal for HALF_UP

/** Round a Decimal to whole cents using HALF_UP (the documented money rounding policy). */
export function roundCents(d: Decimal): Decimal {
  return d.toDecimalPlaces(CENTS_DP, ROUND_HALF_UP);
}

/**
 * What the neighbor is actually charged, derived from a stored Transaction row.
 *
 * This mirrors the `neighborPays` branch of calculateDistribution and exists
 * because that value is NOT persisted on the Transaction. Three call sites had
 * to re-derive it, and one of them (the receipt emails) got it wrong: it used
 * `grossAmount - discountAmount`, which is only correct in PRICE_REDUCTION mode.
 * When the discount is waived, or in PLATFORM_CREDITS mode, the neighbor pays
 * full MSRP and the 10% is routed elsewhere.
 *
 * Persisting neighborPays on Transaction would remove the need for this; until
 * that migration is approved, every caller must use this one function.
 */
export function neighborPaysFromTransaction(t: {
  grossAmount: Decimal | number | string;
  discountAmount: Decimal | number | string;
  discountWaived: boolean;
  discountMode: string | null;
  appliedCredits: Decimal | number | string;
}): Decimal {
  const gross = new Decimal(t.grossAmount as any);
  const discount = new Decimal(t.discountAmount as any);
  const credits = new Decimal(t.appliedCredits as any);

  // The neighbor keeps the reduction only in PRICE_REDUCTION mode and only when
  // it has not been waived; otherwise they pay full MSRP.
  const keepsAsPriceReduction = !t.discountWaived && t.discountMode === 'PRICE_REDUCTION';
  const base = keepsAsPriceReduction ? gross.sub(discount) : gross;

  // Credits can never exceed what the sale consumes -- mirrors the clamp in
  // calculateDistribution. Clamping here too keeps this derived value in step
  // with the stored split even for rows written before the clamp existed.
  const creditable = credits.lessThan(0) ? new Decimal(0) : credits;
  const applied = Decimal.min(creditable, base);
  return base.sub(applied);
}
