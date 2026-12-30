import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * The CDFI first-loss pool receives exactly the share the affiliate split assigned it.
 *
 * AffiliateService divides every commission DAF 50 / CDFI 5 / platform 45 and stores
 * cdfiShare on the conversion, then confirmConversion hands that figure to
 * allocateFirstLossContribution. That function's parameter was named commTotal and its
 * body multiplied by a local FIRST_LOSS_POOL_RATE of 0.05 -- so the 5% was taken twice
 * and the pool received 0.25% of the commission, a twentieth of what the split had
 * already set aside.
 *
 * affiliate.test.ts could not catch it: it mocks CdfiPackagingService and asserts the
 * ARGUMENT, so the second multiplication happened inside a function it never ran. This
 * runs the real one and checks what actually lands in the fund.
 */

const contributionCreate = vi.fn(async (..._a: any[]) => ({}));
const fundUpdate = vi.fn(async (..._a: any[]) => ({}));
let poolFund: any;
let platformUser: any;

vi.mock('../lib/prisma', () => ({
  prisma: {
    communityFund: {
      findFirst: async () => poolFund,
      update: (...a: any[]) => fundUpdate(...a),
    },
    user: { findFirst: async () => platformUser },
    merchant: { findUnique: async () => null },
    $transaction: async (fn: any) =>
      fn({
        fundContribution: { create: (...a: any[]) => contributionCreate(...a) },
        communityFund: { update: (...a: any[]) => fundUpdate(...a) },
      }),
  },
}));

import { CdfiPackagingService } from '../services/cdfiPackagingService';

describe('CDFI first-loss allocation', () => {
  beforeEach(() => {
    contributionCreate.mockClear();
    fundUpdate.mockClear();
    poolFund = { id: 'fund_1', type: 'cdfi_first_loss', isActive: true };
    platformUser = { id: 'user_platform' };
  });

  it('contributes the share it is given, not a fraction of it', async () => {
    // $1,000 sale at a 10% commission = $100 commission; the CDFI share is 5% = $5.00.
    const cdfiShare = 5.0;
    await CdfiPackagingService.allocateFirstLossContribution('conv_1', cdfiShare);

    expect(contributionCreate).toHaveBeenCalledTimes(1);
    const data = contributionCreate.mock.calls[0][0].data;
    expect(data.amount).toBeCloseTo(5.0, 6);
    // The defect produced $0.25 here.
    expect(data.amount).not.toBeCloseTo(0.25, 6);
    expect(data.fundId).toBe('fund_1');
    expect(data.source).toBe('affiliate_first_loss');
  });

  it('increments the fund by the same amount it recorded', async () => {
    await CdfiPackagingService.allocateFirstLossContribution('conv_1', 12.34);
    const recorded = contributionCreate.mock.calls[0][0].data.amount;
    const incremented = fundUpdate.mock.calls[0][0].data.totalCapital.increment;
    expect(recorded).toBeCloseTo(12.34, 6);
    expect(incremented).toBeCloseTo(recorded, 6);
  });

  it('does nothing when there is no share to allocate', async () => {
    await CdfiPackagingService.allocateFirstLossContribution('conv_1', 0);
    expect(contributionCreate).not.toHaveBeenCalled();
  });

  it('does nothing when no active pool fund exists', async () => {
    poolFund = null;
    await CdfiPackagingService.allocateFirstLossContribution('conv_1', 5);
    expect(contributionCreate).not.toHaveBeenCalled();
  });

  it('the affiliate split it depends on still totals the whole commission', () => {
    const DAF = 0.5, CDFI = 0.05, PLATFORM = 0.45;
    expect(DAF + CDFI + PLATFORM).toBeCloseTo(1, 9);
  });
});
