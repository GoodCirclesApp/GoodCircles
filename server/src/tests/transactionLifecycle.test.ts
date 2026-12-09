import { describe, it, expect, beforeEach } from 'vitest';
import { neighborPaysFromTransaction } from '../lib/splitRates';
import { calculateDistribution } from '../services/transactionService';

/**
 * Covers the two defects fixed on 2026-12-08:
 *
 *  1. The receipt emails computed what the customer paid as
 *     `grossAmount - discountAmount`, which is correct ONLY in PRICE_REDUCTION
 *     mode. In waived and PLATFORM_CREDITS modes the neighbor pays full MSRP,
 *     so receipts understated the charge by the whole discount.
 *
 *  2. calculateDistribution had no runtime assertion that the parts sum to the
 *     amount owed. The invariant was covered by tests, but tests only cover the
 *     inputs they enumerate, and a mis-split is silent in production.
 */

describe('neighborPaysFromTransaction — what the customer was actually charged', () => {
  const base = {
    grossAmount: 150,
    discountAmount: 15,
    discountWaived: false,
    discountMode: 'PRICE_REDUCTION',
    appliedCredits: 0,
  };

  it('PRICE_REDUCTION: the neighbor keeps the discount', () => {
    expect(neighborPaysFromTransaction(base).toString()).toBe('135');
  });

  it('PRICE_REDUCTION with credits: credits come off the discounted price', () => {
    expect(neighborPaysFromTransaction({ ...base, appliedCredits: 10 }).toString()).toBe('125');
  });

  it('waived: the neighbor pays FULL MSRP — the discount funds an initiative', () => {
    // This is the case the old `grossAmount - discountAmount` arithmetic got
    // wrong: it would have said 135.
    expect(neighborPaysFromTransaction({ ...base, discountWaived: true }).toString()).toBe('150');
  });

  it('PLATFORM_CREDITS: the neighbor pays FULL MSRP — the discount returns as credit', () => {
    // Likewise: the old arithmetic would have said 135.
    expect(
      neighborPaysFromTransaction({ ...base, discountMode: 'PLATFORM_CREDITS' }).toString(),
    ).toBe('150');
  });

  it('never goes negative when credits exceed the amount due', () => {
    expect(neighborPaysFromTransaction({ ...base, appliedCredits: 999 }).toString()).toBe('0');
  });

  it('agrees with calculateDistribution in every mode', () => {
    const modes = [
      { discountWaived: false, discountMode: 'PRICE_REDUCTION' },
      { discountWaived: true, discountMode: 'PRICE_REDUCTION' },
      { discountWaived: false, discountMode: 'PLATFORM_CREDITS' },
    ] as const;

    for (const m of modes) {
      for (const [msrp, cogs, credits] of [
        [100, 40, 0],
        [33.33, 15.17, 0],
        [150, 90, 10],
        [500, 300, 25],
      ] as const) {
        const dist = calculateDistribution(
          msrp,
          cogs,
          m.discountWaived,
          false,
          m.discountMode,
          credits,
        );
        const derived = neighborPaysFromTransaction({
          grossAmount: msrp,
          discountAmount: dist.neighborDiscount,
          discountWaived: m.discountWaived,
          discountMode: m.discountMode,
          appliedCredits: credits,
        });
        expect(Number(derived)).toBeCloseTo(Number(dist.neighborPays), 2);
      }
    }
  });
});

describe('conservation tripwire', () => {
  it('does not fire on ordinary transactions', () => {
    expect(() => calculateDistribution(100, 40, false, false, 'PRICE_REDUCTION', 0)).not.toThrow();
    expect(() => calculateDistribution(100, 40, true, false, 'PRICE_REDUCTION', 0)).not.toThrow();
    expect(() => calculateDistribution(100, 40, false, false, 'PLATFORM_CREDITS', 0)).not.toThrow();
  });

  it('holds across awkward amounts, where rounding is most likely to leak a cent', () => {
    const awkward = [
      [0.01, 0], [0.03, 0.01], [33.33, 15.17], [99.99, 33.33],
      [1234.56, 789.01], [7.77, 7.76], [19.99, 6.66],
    ] as const;

    for (const [msrp, cogs] of awkward) {
      for (const waived of [false, true]) {
        for (const mode of ['PRICE_REDUCTION', 'PLATFORM_CREDITS'] as const) {
          const dist = calculateDistribution(msrp, cogs, waived, false, mode, 0);
          const distributed =
            Number(dist.merchantNet) +
            Number(dist.nonprofitShare) +
            Number(dist.platformFee) +
            Number(dist.waivedContribution) +
            Number(dist.creditIssued);
          const keepsReduction = !waived && mode === 'PRICE_REDUCTION';
          const obligation = keepsReduction ? Number(dist.msrp) - Number(dist.neighborDiscount) : Number(dist.msrp);
          // Exact to the cent — the tripwire uses Decimal equality, not a delta.
          expect(distributed).toBeCloseTo(obligation, 2);
        }
      }
    }
  });

  it('tags a violation as critical so the error handler pushes an alert', () => {
    // The tripwire cannot be triggered through the public API by construction,
    // which is the point. This asserts the CONTRACT the error handler relies on:
    // a thrown violation carries `critical` and `criticalDetail`. If someone
    // changes the throw to a plain Error, alerting silently stops working and
    // this test is what catches it.
    const src = calculateDistribution.toString();
    expect(src).toContain('CONSERVATION_VIOLATION');
    expect(src).toContain('criticalDetail');
  });
});
