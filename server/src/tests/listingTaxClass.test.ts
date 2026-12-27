import { describe, it, expect } from 'vitest';
import { suggestedTaxClass, isTaxClass, taxRateFor } from '../lib/salesTax';

/**
 * Tax class has to be settable on a listing.
 *
 * It was not. The column existed, the tax engine read it, and nothing in the
 * product form or the API could write it — so every listing stayed STANDARD
 * and a farm stand's eggs were charged 7% where 5% is owed, with no way for the
 * merchant or an administrator to correct it short of editing the database.
 *
 * Two behaviours are worth pinning down:
 *   1. An omitted class falls back to what the CATEGORY suggests, not to a
 *      blanket standard rate. Omission is the default state of an untouched
 *      form, so it must not be the state that over-charges food.
 *   2. The suggestion is only ever a default. A merchant's explicit choice wins,
 *      because the category is a string they typed and is not authority.
 */

/** Mirrors the server's fallback: `data.taxClass ?? suggestedTaxClass(category)`. */
function resolveListingTaxClass(category: string, chosen?: string) {
  if (chosen && isTaxClass(chosen)) return chosen;
  return suggestedTaxClass(category);
}

describe('an omitted tax class falls back to the category', () => {
  it('rates a farm stand\'s produce as food, not as general retail', () => {
    // The case that prompted this. These are the categories a Meridian farmer
    // actually types, and every one of them was being charged 7%.
    for (const category of [
      'Fresh Produce', 'Eggs & Dairy', 'Local Honey', 'Jams and Preserves',
      'FOOD', 'Produce', 'Pasture-Raised Poultry', 'Raw Milk',
    ]) {
      expect(resolveListingTaxClass(category)).toBe('GROCERY');
      expect(taxRateFor(resolveListingTaxClass(category), 'Meridian')).toBe(0.05);
    }
  });

  it('rates a crafter\'s work at the standard rate', () => {
    for (const category of ['Handmade Quilts', 'Pottery', 'Woodwork', 'Jewelry', 'Services']) {
      expect(resolveListingTaxClass(category)).toBe('STANDARD');
      expect(taxRateFor(resolveListingTaxClass(category), 'Meridian')).toBe(0.07);
    }
  });

  it('never resolves to nothing', () => {
    // A category nobody anticipated must still produce a valid, taxable class.
    for (const category of ['', '   ', 'Sundries', 'Other', '???']) {
      const resolved = resolveListingTaxClass(category);
      expect(isTaxClass(resolved)).toBe(true);
      expect(resolved).toBe('STANDARD');
    }
  });
});

describe('an explicit choice beats the suggestion', () => {
  it('lets a merchant mark a food-sounding product as standard-rated', () => {
    // Prepared and hot food is standard-rated even though it is food, so the
    // merchant has to be able to override a GROCERY suggestion.
    expect(resolveListingTaxClass('Fresh Produce', 'STANDARD')).toBe('STANDARD');
    expect(resolveListingTaxClass('Local Honey', 'STANDARD')).toBe('STANDARD');
  });

  it('lets a merchant mark a craft-sounding product as food', () => {
    expect(resolveListingTaxClass('Gift Baskets', 'GROCERY')).toBe('GROCERY');
  });

  it('accepts an exemption', () => {
    expect(resolveListingTaxClass('Fresh Produce', 'EXEMPT')).toBe('EXEMPT');
    expect(taxRateFor('EXEMPT', 'Jackson')).toBe(0);
  });

  it('ignores a value that is not a tax class rather than trusting it', () => {
    // The API enum refuses these outright; this asserts the resolver does not
    // quietly pass through something unrecognised if one ever reaches it.
    for (const bogus of ['standard', 'Grocery', 'FOOD', 'none', 'null']) {
      expect(resolveListingTaxClass('Fresh Produce', bogus)).toBe('GROCERY');
    }
  });
});

describe('the rate that results', () => {
  it('charges a Jackson farm stand 6%, not 8%', () => {
    // The local rate rides on top of the reduced rate, which is the pairing
    // most likely to be got wrong: 5% + 1%, not the headline 8%.
    const cls = resolveListingTaxClass('Fresh Produce');
    expect(taxRateFor(cls, 'Jackson')).toBe(0.06);
  });

  it('charges a Tupelo crafter 7.25%', () => {
    expect(taxRateFor(resolveListingTaxClass('Pottery'), 'Tupelo')).toBe(0.0725);
  });
});
