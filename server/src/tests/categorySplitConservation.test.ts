import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * One authorized split, applied to every category.
 *
 * A 10% consumer discount off MSRP, then 10% of net profit to the nonprofit and 1% to
 * the platform, leaving the merchant the 89% residual. The server enforces exactly this
 * in transactionService.calculateDistribution, which takes no category argument at all.
 *
 * Two separate defects came out of the client pretending otherwise.
 *
 * 1. CONSERVATION. getEffectiveRates applied per-category overrides to the donation and
 *    platform rates while merchantNet was taken as a FLAT 0.89 of net profit, so the
 *    three shares stopped summing to net profit: "Groceries & Staples" (5% / 0.5%) left
 *    5.5c of every profit dollar belonging to nobody, and "Professional Services"
 *    (12% / 1.5%) claimed 102.5c of it. merchantNet is now the residual, exactly as the
 *    server derives it, so the shares sum for any rates at all.
 *
 * 2. THE QUOTED PRICE. Those overrides also changed the DISCOUNT, which the server never
 *    applied. On a $100 item costing $60 the cart showed a Professional Services listing
 *    at $85.00 and the server charged $90.00 -- a customer billed more than the screen
 *    said -- while a grocery listing showed $95.00 against $90.00 charged, with the
 *    nonprofit promised $1.75 and paid $3.00. No discount other than 10% is authorized,
 *    so the overrides are gone from the default policy and getEffectiveRates no longer
 *    applies any.
 *
 * The cart tests that existed used 'Crafts' and 'Fresh Produce' with
 * `categoryOverrides: {}`, so not one of them ever exercised an override.
 */

// Mock + spies declared before the imports that pull the mocked module in, matching
// the pattern proven in deferredMerchantTransfer.test.ts.
let policyRow: any;
let proposalRow: any;
const policyUpdate = vi.fn(async (..._a: any[]) => ({}));

vi.mock('../lib/prisma', () => ({
  prisma: {
    governanceProposal: {
      findUnique: async () => proposalRow,
      update: async () => ({}),
    },
    fiscalPolicy: { update: (...a: any[]) => policyUpdate(...a) },
    $transaction: async (ops: any[]) => Promise.all(ops),
  },
}));

import { calculateOrderTotals, getEffectiveRates } from '../../../utils/financeEngine';
import { calculateDistribution } from '../services/transactionService';
import { GovernanceService } from '../services/governanceService';

// Deliberately still carrying the overrides that used to ship, so these tests prove
// they are IGNORED rather than merely absent. A policy can still acquire them through
// governance; the cart must not act on them either way.
const POLICY_WITH_STALE_OVERRIDES: any = {
  discountRate: 0.10,
  donationRate: 0.10,
  platformFeeRate: 0.01,
  taxRate: 0.07,
  currencyCode: 'USD',
  symbol: '$',
  categoryOverrides: {
    'Groceries & Staples': { discountRate: 0.05, donationRate: 0.05, platformFeeRate: 0.005 },
    'Electronics': { discountRate: 0.07, donationRate: 0.08, platformFeeRate: 0.01 },
    'Professional Services': { discountRate: 0.15, donationRate: 0.12, platformFeeRate: 0.015 },
  },
};

const CATEGORIES = ['Crafts', 'Groceries & Staples', 'Electronics', 'Professional Services'];

const totals = (price: number, cogs: number, category: string, taxClass = 'STANDARD',
                waived = false, mode: any = 'PRICE_REDUCTION') =>
  calculateOrderTotals(
    [{ product: { price, cogs, category, taxClass } as any, quantity: 1 }] as any,
    'CASH', POLICY_WITH_STALE_OVERRIDES, waived, mode, 0, 'Meridian',
  ) as any;

describe('the cart quotes what the server charges', () => {
  for (const category of CATEGORIES) {
    it(`"${category}": price and nonprofit share agree with calculateDistribution`, () => {
      const taxClass = category === 'Groceries & Staples' ? 'GROCERY' : 'STANDARD';
      const client = totals(100, 60, category, taxClass);
      const server: any = calculateDistribution(100, 60, false, false, 'PRICE_REDUCTION', 0, taxClass as any, 'Meridian');

      expect(client.subtotal).toBeCloseTo(Number(server.neighborPays), 2);
      expect(client.accounting.donationAmount).toBeCloseTo(Number(server.nonprofitShare), 2);
      expect(client.accounting.merchantNet).toBeCloseTo(Number(server.merchantNet), 2);
    });
  }

  it('a Professional Services listing is no longer quoted below what is charged', () => {
    // Was $85.00 displayed against $90.00 charged.
    const client = totals(100, 60, 'Professional Services');
    expect(client.subtotal).toBeCloseTo(90, 2);
  });

  it('a grocery listing is no longer quoted above what is charged', () => {
    // Was $95.00 displayed against $90.00 charged, with the nonprofit short $1.25.
    const client = totals(100, 60, 'Groceries & Staples', 'GROCERY');
    expect(client.subtotal).toBeCloseTo(90, 2);
    expect(client.accounting.donationAmount).toBeCloseTo(3, 2);
  });

  it('stale overrides on a policy are ignored, not obeyed', () => {
    for (const category of CATEGORIES) {
      const r = getEffectiveRates(category, POLICY_WITH_STALE_OVERRIDES);
      expect(r.discountRate).toBe(0.10);
      expect(r.donationRate).toBe(0.10);
      expect(r.platformFeeRate).toBe(0.01);
    }
  });
});

describe('the three profit shares conserve', () => {
  for (const category of CATEGORIES) {
    it(`"${category}": merchant + nonprofit + platform equals the price charged`, () => {
      const t = totals(200, 120, category);
      expect(t.accounting.merchantNet + t.accounting.donationAmount + t.accounting.platformFee)
        .toBeCloseTo(t.subtotal, 9);
    });

    it(`"${category}": the merchant is never paid more than the sale produced`, () => {
      const t = totals(200, 120, category);
      expect(t.accounting.merchantNet).toBeLessThanOrEqual(t.subtotal + 1e-9);
      expect(t.accounting.merchantNet).toBeGreaterThanOrEqual(0);
    });
  }

  it('the split lands where it should on a $200 item costing $120', () => {
    // 10% off -> $180.00 charged, $60.00 net profit. Nonprofit $6.00, platform $0.60,
    // merchant residual $53.40, so merchantNet is $173.40.
    const t = totals(200, 120, 'Professional Services');
    expect(t.subtotal).toBeCloseTo(180, 2);
    expect(t.accounting.grossProfit).toBeCloseTo(60, 2);
    expect(t.accounting.donationAmount).toBeCloseTo(6.0, 2);
    expect(t.accounting.platformFee).toBeCloseTo(0.6, 2);
    expect(t.accounting.merchantNet).toBeCloseTo(173.4, 2);
  });

  it('holds when the discount is waived and when it becomes credit', () => {
    for (const mode of ['PRICE_REDUCTION', 'PLATFORM_CREDITS']) {
      for (const waived of [false, true]) {
        const t = totals(200, 120, 'Professional Services', 'STANDARD', waived, mode);
        expect(t.accounting.merchantNet + t.accounting.donationAmount + t.accounting.platformFee)
          .toBeCloseTo(t.accounting.totalCogs + t.accounting.grossProfit, 9);
      }
    }
  });
});

describe('governance refuses a category override that leaves the merchant nothing', () => {
  beforeEach(() => {
    policyUpdate.mockClear();
    policyRow = {
      id: 'pol_1',
      discountRate: 0.10,
      nonprofitRate: 0.10,
      platformRate: 0.01,
      categoryOverrides: {},
    };
    proposalRow = { id: 'prop_1', policyId: 'pol_1', policy: policyRow, proposedChanges: {} };
  });

  it('rejects a category claiming more of net profit than exists', async () => {
    // nonprofitRate / platformRate are also top-level policy keys, so a proposal using
    // the server naming is caught by the top-level guard before the category guard sees
    // it. Either way it is refused and nothing is written, which is the property that
    // matters -- so this asserts the refusal rather than the wording.
    proposalRow.proposedChanges = { category: 'Electronics', nonprofitRate: 0.9, platformRate: 0.2 };
    await expect(GovernanceService.executeProposal('prop_1')).rejects.toThrow(/rejected/);
    expect(policyUpdate).not.toHaveBeenCalled();
  });

  it('rejects it under the client naming too (donationRate / platformFeeRate)', async () => {
    proposalRow.proposedChanges = { category: 'Electronics', donationRate: 0.95, platformFeeRate: 0.1 };
    await expect(GovernanceService.executeProposal('prop_1')).rejects.toThrow(/leaves the merchant nothing/);
    expect(policyUpdate).not.toHaveBeenCalled();
  });

  it('rejects a rate outside 0..1', async () => {
    proposalRow.proposedChanges = { category: 'Electronics', donationRate: 1.4 };
    await expect(GovernanceService.executeProposal('prop_1')).rejects.toThrow(/outside 0\.\.1/);
    expect(policyUpdate).not.toHaveBeenCalled();
  });

  it('rejects an override already banked on the policy, not only the one proposed', async () => {
    policyRow.categoryOverrides = { Electronics: { donationRate: 0.99, platformFeeRate: 0.02 } };
    proposalRow.proposedChanges = { discountRate: 0.12 };
    await expect(GovernanceService.executeProposal('prop_1')).rejects.toThrow(/Electronics/);
    expect(policyUpdate).not.toHaveBeenCalled();
  });

  it('accepts an override that conserves', async () => {
    proposalRow.proposedChanges = { category: 'Electronics', donationRate: 0.08, platformFeeRate: 0.01 };
    await GovernanceService.executeProposal('prop_1');
    expect(policyUpdate).toHaveBeenCalled();
  });
});
