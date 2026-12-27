import { Decimal } from '@prisma/client/runtime/library';
import { roundCents } from './splitRates';

// ─────────────────────────────────────────────────────────────────────────────
// Mississippi sales tax. Single source of truth for every rate and every
// taxability decision.
//
// WHAT COLLECTED TAX IS: the state's money, held briefly. It is never revenue,
// never part of net profit, and never enters the merchant / nonprofit /
// platform split. The conservation tripwire in calculateDistribution asserts
// that the split sums to what the buyer owes for the GOODS; tax sits outside
// that sum deliberately, and must stay outside it.
//
// MISSISSIPPI IS UNUSUAL in a way that simplifies this: services are taxable by
// default, the reverse of most states. So a crafter's goods and a handyman's
// labour are both standard-rated, and there is no goods/services branch here.
//
// Rates below are Mississippi's as of December 2026. They are the one thing in
// this file that goes stale without warning; the env overrides exist so a rate
// change does not need a deploy.
// ─────────────────────────────────────────────────────────────────────────────

/** General rate: tangible personal property and most services. */
export const MS_STATE_RATE = Number(process.env.MS_STATE_RATE ?? 0.07);

/**
 * Reduced rate for food for human consumption (SNAP-eligible groceries),
 * 5% since 1 July 2025. This is the rate that matters most to Good Circles:
 * the launch market is small farmers, and produce, eggs, honey and preserves
 * are groceries, not general retail.
 *
 * It does NOT cover prepared or hot food, which is standard-rated. That
 * distinction is a judgement about a specific product, which is why tax class
 * lives on the product rather than being guessed from a category string.
 */
export const MS_GROCERY_RATE = Number(process.env.MS_GROCERY_RATE ?? 0.05);

/**
 * The only two cities in Mississippi that add a local rate. Counties levy none.
 * Meridian, Biloxi, Gulfport and Hattiesburg are all at the plain state rate,
 * so the Meridian corridor this launches into is 7% throughout.
 */
const CITY_RATES: Record<string, number> = {
  jackson: 0.08,   // 7% state + 1% local
  tupelo: 0.0725,  // 7% state + 0.25% local
};

/**
 * How a product is treated for sales tax.
 *
 * STANDARD is the default, and deliberately so: in Mississippi the default is
 * taxable, and the liability for under-collecting falls on the collector. A
 * product mis-classified as STANDARD over-charges a buyer by 2%; a product
 * mis-classified as GROCERY leaves Good Circles owing the difference to the
 * state out of its own pocket.
 */
export type TaxClass = 'STANDARD' | 'GROCERY' | 'EXEMPT';

export const TAX_CLASSES: TaxClass[] = ['STANDARD', 'GROCERY', 'EXEMPT'];

export function isTaxClass(value: unknown): value is TaxClass {
  return typeof value === 'string' && (TAX_CLASSES as string[]).includes(value);
}

/**
 * A default tax class suggested from a free-text category, used only when
 * seeding or when a product predates the taxClass column. It is a HINT for a
 * human to confirm, never an authority: the categories in this system are
 * arbitrary strings a merchant typed.
 */
export function suggestedTaxClass(category: string | null | undefined): TaxClass {
  const c = (category ?? '').toLowerCase();
  // Grocery-ish words that a Meridian farm stand would actually use.
  if (/food|grocer|produce|vegetable|fruit|egg|dairy|milk|honey|jam|preserve|meat|poultry/.test(c)) {
    return 'GROCERY';
  }
  return 'STANDARD';
}

/**
 * Reduce a city as typed into something matchable.
 *
 * Jackson and Tupelo both sit inside the Meridian corridor this launches into,
 * so these two names are the difference between collecting the right tax and
 * owing the state 1% out of pocket. A merchant typing "Jackson, MS" or
 * "JACKSON " must not be read as somewhere with no local rate.
 *
 * Matching stays EXACT on the normalised form. No fuzzy matching: "Jackson
 * County" is not the city of Jackson, and guessing in either direction is worse
 * than the plain state rate.
 */
export function normalizeCity(city?: string | null): string {
  return (city ?? '')
    .toLowerCase()
    .replace(/[.,]/g, ' ')
    .replace(/\s+(ms|mississippi)\s*$/, ' ')  // trailing state, however written
    .replace(/\s+/g, ' ')
    .trim();
}

/** True when a city carries a local rate on top of the state rate. */
export function hasLocalRate(city?: string | null): boolean {
  return CITY_RATES[normalizeCity(city)] !== undefined;
}

/**
 * The combined rate for a tax class in a given Mississippi city.
 *
 * An unrecognised city is NOT an error: all but two Mississippi cities are at
 * the plain state rate, so falling back to it is correct for everywhere except
 * Jackson and Tupelo. A MISSING city is a different matter, and is refused by
 * resolveTaxCity before a sale gets here.
 */
export function taxRateFor(taxClass: TaxClass, city?: string | null): number {
  if (taxClass === 'EXEMPT') return 0;

  const base = taxClass === 'GROCERY' ? MS_GROCERY_RATE : MS_STATE_RATE;
  const local = CITY_RATES[normalizeCity(city)];
  if (local === undefined) return base;

  // The local portion rides on top of whichever state rate applies to the class,
  // so a grocery sold in Jackson is 5% + 1%, not 8%.
  return Number((base + (local - MS_STATE_RATE)).toFixed(6));
}

/**
 * The city a sale is taxed in, or a refusal.
 *
 * Deliberately strict. With Jackson and Tupelo in the corridor, a merchant with
 * no city on file would silently be taxed at the state rate, under-collecting
 * 1% or 0.25% on every sale they ever make — and under-collected sales tax is
 * the platform's liability, payable with penalties and interest, long after the
 * money has been paid out and spent.
 *
 * Refusing one checkout is recoverable in a minute by filling in an address.
 * Under-collecting silently is discovered by an auditor.
 */
export function resolveTaxCity(merchantCity: string | null | undefined, merchantName?: string): string {
  const normalized = normalizeCity(merchantCity);
  if (!normalized) {
    const err: any = new Error(
      `Sales tax cannot be determined for ${merchantName ? `"${merchantName}"` : 'this merchant'} ` +
      'because no business city is on file. Mississippi sales tax is sourced to the seller\'s ' +
      'location, and two cities in this region (Jackson and Tupelo) charge more than the state ' +
      'rate, so the city cannot be assumed. Add the business city to the merchant\'s profile ' +
      'and the sale will go through. Nothing has been charged.'
    );
    err.status = 409;
    err.code = 'TAX_CITY_UNKNOWN';
    throw err;
  }
  return normalized;
}

/**
 * Tax on a taxable sale price, to exact cents.
 *
 * The base is the price of the GOODS — after the consumer discount, which is a
 * genuine price reduction by the seller, and before platform credits, which are
 * a way of paying rather than a reduction in price. It excludes the card cost:
 * tax is computed first and the card price is grossed up over the taxed total,
 * so the card uplift covers the processor's fee on the tax as well.
 *
 * Whether the card uplift is itself part of "gross proceeds of sales" under
 * Miss. Code is a question for an accountant, not for this function. It is
 * excluded here, which is the reading that charges the buyer less.
 */
export function computeTax(
  taxableBase: Decimal | number | string,
  taxClass: TaxClass,
  city?: string | null,
): Decimal {
  const base = new Decimal(taxableBase as any);
  if (base.lessThanOrEqualTo(0)) return new Decimal(0);
  const rate = taxRateFor(taxClass, city);
  if (rate <= 0) return new Decimal(0);
  return roundCents(base.mul(new Decimal(rate)));
}
