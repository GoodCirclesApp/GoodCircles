import { describe, it, expect } from 'vitest';
import { calculateDistribution } from '../services/transactionService';
import { neighborPaysFromTransaction } from '../lib/splitRates';

/**
 * Credits are closed-loop value a neighbor earned. Redeeming more of them than
 * a sale consumes destroys that value outright, and the old code did exactly
 * that: neighborPays was floored at zero while appliedCredits kept the full
 * requested figure -- and appliedCredits is what the webhook passes to
 * CreditService.redeemCredits.
 */

const dist = (gross: number, cogs: number, credits: number) =>
  calculateDistribution(gross, cogs, false, false, 'PRICE_REDUCTION', credits);

describe('credit clamping in calculateDistribution', () => {
  it('never redeems more credit than the sale consumes', () => {
    // $20 item, 10% off => $18 due. Neighbor offers $50 of credits.
    const d = dist(20, 8, 50);
    expect(Number(d.neighborPays)).toBe(0);
    // The bug: this used to be 50, so $32 of earned credit was burned.
    expect(Number(d.appliedCredits)).toBe(18);
  });

  it('leaves credits and payment summing to the full obligation', () => {
    const d = dist(20, 8, 50);
    expect(Number(d.appliedCredits) + Number(d.neighborPays)).toBeCloseTo(18, 2);
  });

  it('applies the full amount when the sale can absorb it', () => {
    const d = dist(100, 40, 25);
    expect(Number(d.appliedCredits)).toBe(25);
    expect(Number(d.neighborPays)).toBe(65); // 90 due - 25
  });

  it('handles credits exactly equal to the amount due', () => {
    const d = dist(20, 8, 18);
    expect(Number(d.appliedCredits)).toBe(18);
    expect(Number(d.neighborPays)).toBe(0);
  });

  it('refuses a negative credit amount instead of inflating the bill', () => {
    // sub() of a negative would RAISE neighborPays and hand back negative
    // credit, which redeemCredits would treat as an issuance.
    const d = dist(20, 8, -10);
    expect(Number(d.appliedCredits)).toBe(0);
    expect(Number(d.neighborPays)).toBe(18);
  });

  it('treats zero credits as a no-op', () => {
    const d = dist(20, 8, 0);
    expect(Number(d.appliedCredits)).toBe(0);
    expect(Number(d.neighborPays)).toBe(18);
  });

  it('clamps against full MSRP when the discount is waived', () => {
    // Waived => neighbor owes full MSRP, so more credit is absorbable.
    const d = calculateDistribution(20, 8, true, false, 'PRICE_REDUCTION', 50);
    expect(Number(d.appliedCredits)).toBe(20);
    expect(Number(d.neighborPays)).toBe(0);
  });

  it('clamps against full MSRP in PLATFORM_CREDITS mode', () => {
    const d = calculateDistribution(20, 8, false, false, 'PLATFORM_CREDITS', 50);
    expect(Number(d.appliedCredits)).toBe(20);
    expect(Number(d.neighborPays)).toBe(0);
  });

  it('still conserves the split when credits are clamped', () => {
    // The runtime tripwire throws on violation, so reaching here proves the
    // split still sums to the pre-credit obligation.
    expect(() => dist(33.33, 11.11, 9999)).not.toThrow();
  });
});

describe('neighborPaysFromTransaction stays in step', () => {
  it('clamps an over-large stored credit rather than returning a negative', () => {
    const pays = neighborPaysFromTransaction({
      grossAmount: 20,
      discountAmount: 2,
      discountWaived: false,
      discountMode: 'PRICE_REDUCTION',
      appliedCredits: 50,
    });
    expect(Number(pays)).toBe(0);
  });

  it('ignores a negative stored credit', () => {
    const pays = neighborPaysFromTransaction({
      grossAmount: 20,
      discountAmount: 2,
      discountWaived: false,
      discountMode: 'PRICE_REDUCTION',
      appliedCredits: -10,
    });
    expect(Number(pays)).toBe(18);
  });

  it('agrees with calculateDistribution on the same inputs', () => {
    const d = dist(20, 8, 5);
    const pays = neighborPaysFromTransaction({
      grossAmount: 20,
      discountAmount: Number(d.neighborDiscount),
      discountWaived: false,
      discountMode: 'PRICE_REDUCTION',
      appliedCredits: Number(d.appliedCredits),
    });
    expect(Number(pays)).toBeCloseTo(Number(d.neighborPays), 2);
  });
});
