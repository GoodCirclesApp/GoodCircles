import { describe, it, expect } from 'vitest';
import { Decimal } from '@prisma/client/runtime/library';
import { calculateDistribution } from '../services/transactionService';
import { cardPriceFromCashPrice, cardPriceWithTax, CARD_RATE_PCT, CARD_RATE_FIXED } from '../lib/cardPricing';
import {
  computeTax, taxRateFor, suggestedTaxClass, isTaxClass, hasLocalRate, resolveTaxCity,
  normalizeCity, MS_STATE_RATE, MS_GROCERY_RATE,
} from '../lib/salesTax';
import { calculateOrderTotals } from '../../../utils/financeEngine';

/**
 * Mississippi sales tax.
 *
 * Two things have to hold, and the second is the one that was broken for the
 * whole of this project's life:
 *
 *   1. Collected tax is the STATE'S money. It must never enter net profit or
 *      the merchant/nonprofit/platform split, and the conservation tripwire
 *      must still pass on a taxed sale.
 *   2. The total the cart DISPLAYS must equal the total Stripe CHARGES. Before
 *      this work the cart showed 8.25% tax on a total the server never charged
 *      at all -- a $99.30 display against a $93.00 charge.
 */

describe('Mississippi rates', () => {
  it('is 7% for general goods and for services', () => {
    // Mississippi taxes services by default, the reverse of most states, so
    // there is no goods/services branch to get wrong.
    expect(taxRateFor('STANDARD')).toBe(0.07);
    expect(MS_STATE_RATE).toBe(0.07);
  });

  it('is 5% for food for human consumption', () => {
    expect(taxRateFor('GROCERY')).toBe(0.05);
    expect(MS_GROCERY_RATE).toBe(0.05);
  });

  it('is nothing for an exempt product', () => {
    expect(taxRateFor('EXEMPT')).toBe(0);
    expect(taxRateFor('EXEMPT', 'jackson')).toBe(0);
    expect(computeTax(100, 'EXEMPT').toString()).toBe('0');
  });

  it('adds the local rate in the only two cities that have one', () => {
    expect(taxRateFor('STANDARD', 'Jackson')).toBe(0.08);
    expect(taxRateFor('STANDARD', 'Tupelo')).toBe(0.0725);
    // The local portion rides on top of whichever state rate applies.
    expect(taxRateFor('GROCERY', 'Jackson')).toBe(0.06);
    expect(taxRateFor('GROCERY', 'Tupelo')).toBe(0.0525);
  });

  it('leaves the launch market at the plain state rate', () => {
    for (const city of ['Meridian', 'Biloxi', 'Gulfport', 'Hattiesburg', 'Philadelphia']) {
      expect(taxRateFor('STANDARD', city)).toBe(0.07);
    }
  });

  it('is not confused by how a merchant typed the city', () => {
    // Jackson and Tupelo are both inside the Meridian corridor, so these two
    // names are the difference between the right tax and a 1% liability.
    for (const v of ['Jackson', '  JACKSON ', 'jackson, MS', 'Jackson MS', 'Jackson, Mississippi', 'jackson.']) {
      expect(taxRateFor('STANDARD', v)).toBe(0.08);
    }
    for (const v of ['Tupelo', 'tupelo, ms', 'TUPELO Mississippi']) {
      expect(taxRateFor('STANDARD', v)).toBe(0.0725);
    }
    expect(hasLocalRate('Jackson, MS')).toBe(true);
    expect(hasLocalRate('Meridian')).toBe(false);
  });

  it('does not guess from a name that merely contains a city', () => {
    // "Jackson County" is not the city of Jackson. Guessing in either direction
    // is worse than the plain state rate.
    expect(taxRateFor('STANDARD', 'Jackson County')).toBe(0.07);
    expect(taxRateFor('STANDARD', 'North Jackson Heights')).toBe(0.07);
  });

  it('refuses a sale rather than assume a jurisdiction', () => {
    // Under-collecting is the platform's liability, payable with penalties long
    // after the money is gone. Refusing one checkout is a minute's work.
    expect(() => resolveTaxCity(null, 'Probe Shop')).toThrow(/no business city is on file/);
    expect(() => resolveTaxCity('   ', 'Probe Shop')).toThrow(/Nothing has been charged/);
    expect(resolveTaxCity('Jackson, MS')).toBe('jackson');
    expect(resolveTaxCity('Meridian')).toBe('meridian');
  });

  it('defaults an unrecognised class to taxable rather than to free', () => {
    // Under-collecting is the platform's liability; over-collecting is a
    // refundable error. The default has to fall on the safe side.
    expect(isTaxClass('WHATEVER')).toBe(false);
    expect(suggestedTaxClass('Handmade Quilts')).toBe('STANDARD');
    expect(suggestedTaxClass(null)).toBe('STANDARD');
  });

  it('suggests the grocery class for what a farm stand actually sells', () => {
    for (const c of ['Fresh Produce', 'Eggs & Dairy', 'Local Honey', 'Jams and Preserves', 'FOOD']) {
      expect(suggestedTaxClass(c)).toBe('GROCERY');
    }
  });

  it('rounds to whole cents', () => {
    // $19.99 at 7% = $1.3993
    expect(computeTax('19.99', 'STANDARD').toString()).toBe('1.4');
    expect(computeTax(0, 'STANDARD').toString()).toBe('0');
    expect(computeTax(-5, 'STANDARD').toString()).toBe('0');
  });
});

describe('tax stays out of the split', () => {
  // MSRP $100, COGS $60 → cash price $90, profit $30.
  const taxed = () => calculateDistribution(100, 60, false, false, 'PRICE_REDUCTION', 0, 'STANDARD', 'Meridian');
  const untaxed = () => calculateDistribution(100, 60, false, false, 'PRICE_REDUCTION', 0, 'EXEMPT', 'Meridian');

  it('does not change any party\'s share', () => {
    const a = taxed();
    const b = untaxed();
    expect(a.merchantNet.toString()).toBe(b.merchantNet.toString());
    expect(a.nonprofitShare.toString()).toBe(b.nonprofitShare.toString());
    expect(a.platformFee.toString()).toBe(b.platformFee.toString());
    expect(a.profit.toString()).toBe(b.profit.toString());
  });

  it('does not change neighborPays, which the conservation tripwire checks', () => {
    // The tripwire asserts the split sums to the pre-credit obligation. If tax
    // were inside that sum, every taxed sale would throw.
    expect(taxed().neighborPays.toString()).toBe('90');
    expect(taxed().neighborPays.toString()).toBe(untaxed().neighborPays.toString());
  });

  it('is collected on top, at the right amount', () => {
    const d = taxed();
    expect(d.taxCollected.toString()).toBe('6.3');  // $90 × 7%
    expect(d.taxRate).toBe(0.07);
    expect(d.neighborTotalDue.toString()).toBe('96.3');
  });

  it('is computed on the discounted price, not MSRP', () => {
    // The consumer discount is a genuine price reduction by the seller, so it
    // reduces the taxable amount. $90 × 7% = $6.30, not $100 × 7% = $7.00.
    expect(taxed().taxCollected.toString()).toBe('6.3');
  });

  it('is computed on full MSRP when the discount is waived', () => {
    const d = calculateDistribution(100, 60, true, false, 'PRICE_REDUCTION', 0, 'STANDARD', 'Meridian');
    expect(d.taxCollected.toString()).toBe('7'); // $100 × 7%
  });

  it('is not reduced by platform credits, which are a way of paying', () => {
    const d = calculateDistribution(100, 60, false, false, 'PRICE_REDUCTION', 20, 'STANDARD', 'Meridian');
    // Credits cut what is collected, not the price of the goods, so the tax
    // base stays at $90 — the same treatment store credit normally gets.
    expect(d.taxCollected.toString()).toBe('6.3');
    expect(d.neighborPays.toString()).toBe('70');
  });

  it('charges the reduced rate on groceries', () => {
    const d = calculateDistribution(100, 60, false, false, 'PRICE_REDUCTION', 0, 'GROCERY', 'Meridian');
    expect(d.taxCollected.toString()).toBe('4.5'); // $90 × 5%
  });
});

describe('what the cart shows equals what Stripe charges', () => {
  // The cart's own default policy shape. Rates here only affect the discount and
  // the split; the tax figures come from taxClass + city, not from policy.taxRate.
  const policy = {
    discountRate: 0.10, donationRate: 0.10, platformFeeRate: 0.01,
    taxRate: 0.07, currencyCode: 'USD', symbol: '$', categoryOverrides: {},
  };

  function serverCharge(msrp: number, cogs: number, taxClass: any, city: string) {
    const d = calculateDistribution(msrp, cogs, false, false, 'PRICE_REDUCTION', 0, taxClass, city);
    // The card uplift is part of taxable gross proceeds, so the charged total
    // is solved, not sequenced.
    return cardPriceWithTax(d.neighborPays, d.taxRate).amountCharged;
  }

  it('agrees on a standard-rated item paid by card', () => {
    const cart = [{ product: { price: 100, category: 'Crafts', cogs: 60, taxClass: 'STANDARD' } as any, quantity: 1 }];
    const client = calculateOrderTotals(cart as any, 'CARD', policy as any, false, 'PRICE_REDUCTION', 0, 'Meridian');
    const server = serverCharge(100, 60, 'STANDARD', 'Meridian');

    // $6.52, not $6.30: the uplift is part of taxable gross proceeds, so the
    // card buyer is buying at $93.20 (cash $90.00 + uplift $3.20) and owes 7%
    // of that. A cash buyer at $90.00 owes $6.30.
    expect(client.tax).toBeCloseTo(6.52, 2);
    expect(client.totalPaid).toBeCloseTo(Number(server), 2);
    expect(client.totalPaid).toBeCloseTo(99.72, 2);
  });

  it('agrees on a grocery item, at the reduced rate', () => {
    const cart = [{ product: { price: 40, category: 'Fresh Produce', cogs: 25, taxClass: 'GROCERY' } as any, quantity: 1 }];
    const client = calculateOrderTotals(cart as any, 'CARD', policy as any, false, 'PRICE_REDUCTION', 0, 'Meridian');
    const server = serverCharge(40, 25, 'GROCERY', 'Meridian');

    // 5% of the taxable gross proceeds ($36.00 cash + $1.45 uplift = $37.45),
    // not 5% of the bare cash price.
    expect(client.tax).toBeCloseTo(1.87, 2);
    expect(client.totalPaid).toBeCloseTo(Number(server), 2);
  });

  it('charges no tax, and no card uplift on tax, for an exempt item', () => {
    const cart = [{ product: { price: 50, category: 'Donation', cogs: 0, taxClass: 'EXEMPT' } as any, quantity: 1 }];
    const client = calculateOrderTotals(cart as any, 'CARD', policy as any, false, 'PRICE_REDUCTION', 0, 'Meridian');
    expect(client.tax).toBe(0);
  });

  it('gets a mixed cart right, which a single cart-wide rate could not', () => {
    const cart = [
      { product: { price: 100, category: 'Crafts', cogs: 60, taxClass: 'STANDARD' } as any, quantity: 1 },
      { product: { price: 40, category: 'Produce', cogs: 25, taxClass: 'GROCERY' } as any, quantity: 1 },
    ];
    const client = calculateOrderTotals(cart as any, 'CARD', policy as any, false, 'PRICE_REDUCTION', 0, 'Meridian');
    // $90 × 7% = $6.30, plus $36 × 5% = $1.80.
    expect(client.tax).toBeCloseTo(8.10, 2);
  });

  it('adds no card uplift when paying cash', () => {
    const cart = [{ product: { price: 100, category: 'Crafts', cogs: 60, taxClass: 'STANDARD' } as any, quantity: 1 }];
    const client = calculateOrderTotals(cart as any, 'CASH', policy as any, false, 'PRICE_REDUCTION', 0, 'Meridian');
    expect(client.cardFee).toBe(0);
    expect(client.totalPaid).toBeCloseTo(96.30, 2); // $90 + $6.30 tax
  });

  it('taxes a card sale more than a cash sale, because the price is higher', () => {
    const cart = [{ product: { price: 100, category: 'Crafts', cogs: 60, taxClass: 'STANDARD' } as any, quantity: 1 }];
    const byCard = calculateOrderTotals(cart as any, 'CARD', policy as any, false, 'PRICE_REDUCTION', 0, 'Meridian');
    const byCash = calculateOrderTotals(cart as any, 'CASH', policy as any, false, 'PRICE_REDUCTION', 0, 'Meridian');

    // Two real prices, so two tax amounts. That is a consequence of dual
    // pricing, not an inconsistency.
    expect(byCash.tax).toBeCloseTo(6.30, 2);
    expect(byCard.tax).toBeGreaterThan(byCash.tax);
    expect(byCard.tax).toBeCloseTo(6.52, 2);
  });

  it('leaves the platform whole after the processor takes its cut', () => {
    // The reason the charged total is solved rather than sequenced: the platform
    // must still hold the cash price AND the tax it owes the state once Stripe
    // has taken its fee. Rounding must never land the shortfall here.
    for (const [cash, rate] of [[90, 0.07], [36, 0.05], [225, 0.08], [18, 0.0725], [5, 0.07]] as const) {
      const { amountCharged, tax } = cardPriceWithTax(cash, rate);
      const net = Number(amountCharged) - (Number(amountCharged) * CARD_RATE_PCT + CARD_RATE_FIXED);
      expect(net).toBeGreaterThanOrEqual(cash + Number(tax) - 1e-9);
    }
  });

  it('applies the Jackson local rate', () => {
    const cart = [{ product: { price: 100, category: 'Crafts', cogs: 60, taxClass: 'STANDARD' } as any, quantity: 1 }];
    const client = calculateOrderTotals(cart as any, 'CASH', policy as any, false, 'PRICE_REDUCTION', 0, 'Jackson');
    expect(client.tax).toBeCloseTo(7.20, 2); // $90 × 8%
  });
});
