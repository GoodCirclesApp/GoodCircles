import { describe, it, expect } from 'vitest';
import { Decimal } from '@prisma/client/runtime/library';
import { toJson } from '../lib/decimalJson';

/**
 * Prisma serialises a Decimal column to a STRING. Handing a raw row to res.json()
 * sends "18" where the caller expects 18, and nothing announces it until someone
 * calls a number method on it — which is how the merchant portal went down on
 * 24 December the first time anyone created a listing.
 */

describe('toJson', () => {
  it('converts a Decimal to a number', () => {
    expect(toJson(new Decimal('18.00'))).toBe(18);
    expect(typeof toJson(new Decimal('16.20'))).toBe('number');
  });

  it('keeps cents exactly, which is the whole point', () => {
    expect(toJson(new Decimal('0.07'))).toBe(0.07);
    expect(toJson(new Decimal('15.41'))).toBe(15.41);
    // The honey listing's real split, as the public endpoint returns it.
    const row = {
      price: new Decimal('18'),
      memberPrice: new Decimal('16.2'),
      nonprofitShare: new Decimal('0.72'),
      platformFee: new Decimal('0.07'),
      merchantNet: new Decimal('15.41'),
    };
    const out = toJson(row);
    expect(out.nonprofitShare + out.platformFee + out.merchantNet).toBeCloseTo(16.2, 10);
  });

  it('walks nested objects and arrays', () => {
    const out = toJson({
      rows: [
        { amount: new Decimal('1.50'), nested: { fee: new Decimal('0.25') } },
        { amount: new Decimal('2.50'), nested: { fee: new Decimal('0.75') } },
      ],
    });
    expect(out.rows[0].amount).toBe(1.5);
    expect(out.rows[1].nested.fee).toBe(0.75);
  });

  it('leaves Dates alone rather than turning them into a map of internals', () => {
    const when = new Date('2026-12-26T05:56:57.919Z');
    const out = toJson({ createdAt: when });
    expect(out.createdAt).toBeInstanceOf(Date);
    expect(out.createdAt.toISOString()).toBe('2026-12-26T05:56:57.919Z');
  });

  it('passes null, undefined and primitives straight through', () => {
    expect(toJson(null)).toBeNull();
    expect(toJson(undefined)).toBeUndefined();
    expect(toJson('COMPLETED')).toBe('COMPLETED');
    expect(toJson(42)).toBe(42);
    expect(toJson(true)).toBe(true);
    expect(toJson({ a: null, b: undefined })).toEqual({ a: null, b: undefined });
  });

  it('does not rebuild class instances from their enumerable keys', () => {
    class Thing { constructor(public id = 'x') {} describe() { return this.id; } }
    const out = toJson({ thing: new Thing('keep-me') });
    expect(out.thing).toBeInstanceOf(Thing);
    expect(out.thing.describe()).toBe('keep-me');
  });

  it('handles a nullable Decimal column, which most money fields are', () => {
    const out = toJson({ neighborPays: null, amountCharged: new Decimal('16.20') });
    expect(out.neighborPays).toBeNull();
    expect(out.amountCharged).toBe(16.2);
  });

  it('survives an empty array and an empty object', () => {
    expect(toJson([])).toEqual([]);
    expect(toJson({})).toEqual({});
  });
});
