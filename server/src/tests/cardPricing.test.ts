import { describe, it, expect } from 'vitest';
import { Decimal } from '@prisma/client/runtime/library';
import {
  cardPriceFromCashPrice,
  cardCostUplift,
  expectedProcessorFee,
  dualPrice,
  CARD_RATE_PCT,
  CARD_RATE_FIXED,
} from '../lib/cardPricing';

/**
 * The whole point of the gross-up is that the platform is left whole. These
 * tests assert that directly: charge minus the processor's cut must be at
 * least the cash price, never less, across a wide range of amounts.
 */

const net = (cash: number) => {
  const card = cardPriceFromCashPrice(cash);
  return Number(card.sub(expectedProcessorFee(card)));
};

describe('cardPriceFromCashPrice', () => {
  it('nets the cash price exactly on the documented example', () => {
    // (45 + 0.30) / (1 - 0.029) = 46.6529... -> 46.66 rounded up
    const card = cardPriceFromCashPrice(45);
    expect(Number(card)).toBeCloseTo(46.66, 2);
    expect(net(45)).toBeGreaterThanOrEqual(45);
  });

  it('beats the naive formula, which under-collects', () => {
    const naive = new Decimal(45).mul(CARD_RATE_PCT).add(CARD_RATE_FIXED).add(45);
    const naiveNet = Number(naive.sub(expectedProcessorFee(naive)));
    expect(naiveNet).toBeLessThan(45); // the shortfall this replaces
    expect(net(45)).toBeGreaterThanOrEqual(45);
  });

  it('never leaves the platform short, across many amounts', () => {
    for (const cash of [0.01, 0.5, 1, 4.99, 9.99, 12.34, 20, 45, 50, 99.99, 250, 500, 1234.56]) {
      expect(net(cash)).toBeGreaterThanOrEqual(cash - 1e-9);
    }
  });

  it('never overcharges by more than a cent', () => {
    for (const cash of [0.01, 1, 4.99, 12.34, 45, 99.99, 500]) {
      // Rounding up costs the neighbor at most 1c versus the exact solution.
      const exact = (cash + CARD_RATE_FIXED) / (1 - CARD_RATE_PCT);
      expect(Number(cardPriceFromCashPrice(cash)) - exact).toBeLessThanOrEqual(0.01 + 1e-9);
    }
  });

  it('returns whole cents', () => {
    for (const cash of [1.005, 12.344, 45, 99.991]) {
      const card = cardPriceFromCashPrice(cash);
      expect(Number(card)).toBeCloseTo(Math.round(Number(card) * 100) / 100, 10);
    }
  });

  it('is zero for a zero or free order', () => {
    expect(Number(cardPriceFromCashPrice(0))).toBe(0);
    expect(Number(cardCostUplift(0))).toBe(0);
  });

  it('is zero rather than negative for a negative input', () => {
    expect(Number(cardPriceFromCashPrice(-5))).toBe(0);
    expect(Number(cardCostUplift(-5))).toBe(0);
  });

  it('increases monotonically with the cash price', () => {
    let prev = -1;
    for (const cash of [1, 2, 5, 10, 25, 50, 100, 500]) {
      const card = Number(cardPriceFromCashPrice(cash));
      expect(card).toBeGreaterThan(prev);
      prev = card;
    }
  });
});

describe('cardCostUplift', () => {
  it('is always positive for a real order', () => {
    for (const cash of [0.01, 1, 20, 45, 500]) {
      expect(Number(cardCostUplift(cash))).toBeGreaterThan(0);
    }
  });

  it('is dominated by the fixed fee on small baskets', () => {
    // At $1 the 30c fixed fee is most of the uplift -- the economic argument
    // for cash/QR on small purchases.
    const uplift = Number(cardCostUplift(1));
    expect(uplift).toBeGreaterThan(0.3);
    expect(uplift / 1).toBeGreaterThan(0.25); // >25% of a $1 basket
  });

  it('approaches the percentage rate on large baskets', () => {
    const ratio = Number(cardCostUplift(1000)) / 1000;
    expect(ratio).toBeGreaterThan(CARD_RATE_PCT);
    expect(ratio).toBeLessThan(CARD_RATE_PCT + 0.002);
  });

  it('plus the cash price equals the card price', () => {
    for (const cash of [1, 20, 45, 500]) {
      expect(Number(cardCostUplift(cash)) + cash).toBeCloseTo(Number(cardPriceFromCashPrice(cash)), 2);
    }
  });
});

describe('dualPrice', () => {
  it('reports both prices and the cash saving', () => {
    const d = dualPrice(45);
    expect(Number(d.cashPrice)).toBe(45);
    expect(Number(d.cardPrice)).toBeCloseTo(46.66, 2);
    expect(Number(d.savingByPayingCash)).toBeCloseTo(1.66, 2);
  });

  it('keeps the saving equal to the uplift — one number, two framings', () => {
    const d = dualPrice(123.45);
    expect(Number(d.savingByPayingCash)).toBeCloseTo(Number(d.cardCostUplift), 10);
  });
});

describe('rate configuration', () => {
  it('uses Stripe standard domestic card pricing by default', () => {
    expect(CARD_RATE_PCT).toBeCloseTo(0.029, 10);
    expect(CARD_RATE_FIXED).toBeCloseTo(0.30, 10);
  });
});
