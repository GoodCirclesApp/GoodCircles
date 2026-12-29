import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Reconciliation splits the Stripe balance by whose money it is.
 *
 * The failure that matters is not a crash. It is a number that looks plausible
 * and is wrong — sales tax understated, or merchant money counted as revenue —
 * because somebody then moves real money on the strength of it. These tests are
 * about the arithmetic and about which side of the line each dollar falls.
 */

let txRows: any[] = [];
let lastPeriod: any = null;
let createdPeriod: any = null;
let balance: any = { available: [{ currency: 'usd', amount: 0 }], pending: [{ currency: 'usd', amount: 0 }] };
let balanceThrows = false;

vi.mock('../lib/prisma', () => ({
  prisma: {
    transaction: { findMany: async () => txRows },
    reconciliationPeriod: {
      findFirst: async () => lastPeriod,
      findMany: async () => [],
      create: async ({ data }: any) => { createdPeriod = data; return { id: 'per_1', ...data }; },
      update: async ({ data }: any) => ({ id: 'per_1', ...data }),
    },
  },
}));
vi.mock('../services/stripeService', () => ({
  getStripe: () => ({
    balance: {
      retrieve: async () => {
        if (balanceThrows) throw new Error('Stripe is down');
        return balance;
      },
    },
  }),
}));
vi.mock('../utils/logger', () => ({ logger: { info: () => {}, warn: () => {}, error: () => {} } }));

const svc = await import('../services/reconciliationService');

const DAY = 86400_000;
/** Long enough ago that no refund is possible: the default for arithmetic tests. */
const SETTLED = new Date(Date.now() - 60 * DAY);
/** Yesterday: still inside the refund window. */
const REFUNDABLE = new Date(Date.now() - 1 * DAY);

/** One card sale: $50 list, 10% off, $30 COGS → the worked example. */
const sale = (over: Record<string, any> = {}) => ({
  completedAt: SETTLED,
  amountCharged: 50.03, neighborPays: 45,
  platformFee: 0.15, taxCollected: 3.27,
  merchantNet: 43.35, nonprofitShare: 1.5,
  cardCostUplift: 1.76, processorFeeActual: 1.75,
  merchantTransferId: null, nonprofitTransferId: 'tr_np',
  ...over,
});

const bucket = (p: any, key: string) => Number(p.buckets.find((b: any) => b.key === key)!.amount);

beforeEach(() => {
  txRows = []; lastPeriod = null; createdPeriod = null; balanceThrows = false;
  balance = { available: [{ currency: 'usd', amount: 0 }], pending: [{ currency: 'usd', amount: 0 }] };
});

describe('splitting a single sale', () => {
  beforeEach(() => { txRows = [sale()]; });

  it('counts what the buyer actually paid, not the list price', async () => {
    const p = await svc.computePending();
    expect(Number(p.grossCollected)).toBeCloseTo(50.03, 2);
  });

  it('puts sales tax in its own bucket, never in revenue', async () => {
    const p = await svc.computePending();
    expect(bucket(p, 'salesTaxSettled')).toBeCloseTo(3.27, 2);
    expect(bucket(p, 'platformFeeSettled')).toBeCloseTo(0.15, 2);
  });

  it('treats an untransferred merchant share as HELD, not as ours', async () => {
    const p = await svc.computePending();
    expect(bucket(p, 'merchantHeld')).toBeCloseTo(43.35, 2);
    expect(Number(p.merchantPaid)).toBe(0);
  });

  it('moves it out of held once the transfer has fired', async () => {
    txRows = [sale({ merchantTransferId: 'tr_m' })];
    const p = await svc.computePending();
    expect(bucket(p, 'merchantHeld')).toBe(0);
    expect(Number(p.merchantPaid)).toBeCloseTo(43.35, 2);
  });

  it('counts a nonprofit share as owed when its transfer failed', async () => {
    txRows = [sale({ nonprofitTransferId: null })];
    const p = await svc.computePending();
    expect(bucket(p, 'nonprofitOwed')).toBeCloseTo(1.5, 2);
    expect(Number(p.nonprofitPaid)).toBe(0);
  });

  it('accounts for every dollar collected', async () => {
    const p = await svc.computePending();
    expect(Math.abs(Number(p.unallocated))).toBeLessThan(0.01);
  });
});

describe('what counts', () => {
  it('ignores cash sales — they never touch the Stripe balance', async () => {
    // findMany is mocked, so assert the FILTER rather than the result: a cash
    // sale slipping in would inflate every bucket against money Stripe never held.
    const { prisma } = await import('../lib/prisma');
    const spy = vi.spyOn(prisma.transaction, 'findMany');
    txRows = [];
    await svc.computePending();
    const where = (spy.mock.calls[0] as any)[0].where;
    expect(where.paymentMethod).toEqual({ not: 'CASH' });
    expect(where.status).toBe('COMPLETED');
  });

  it('starts from the last closed period, not from the beginning', async () => {
    const cutoff = new Date('2026-12-20T00:00:00Z');
    lastPeriod = { periodEnd: cutoff, closedAt: cutoff };
    const { prisma } = await import('../lib/prisma');
    const spy = vi.spyOn(prisma.transaction, 'findMany');
    await svc.computePending();
    const where = (spy.mock.calls.at(-1) as any)[0].where;
    expect(where.completedAt.gt).toEqual(cutoff);
  });
});

describe('the Stripe mesh', () => {
  beforeEach(() => { txRows = [sale()]; });

  it('flags a shortfall when the balance cannot cover what is owed', async () => {
    // Owed = tax 3.27 + held 43.35 = 46.62. Balance $10 cannot cover it.
    balance = { available: [{ currency: 'usd', amount: 1000 }], pending: [] };
    const p = await svc.computePending();
    expect(Number(p.stripeSurplus)).toBeLessThan(0);
  });

  it('shows a surplus when the balance comfortably covers it', async () => {
    balance = { available: [{ currency: 'usd', amount: 20000 }], pending: [] };
    const p = await svc.computePending();
    // Only the merchant's held share has to stay; the settled tax and fee are
    // payable out, so they are no longer deducted from the surplus.
    expect(Number(p.stripeSurplus)).toBeCloseTo(200 - 43.35, 2);
    expect(Number(p.mustStayInStripe)).toBeCloseTo(43.35, 2);
    expect(Number(p.movableToRelay)).toBeCloseTo(3.27 + 0.15, 2);
  });

  it('still returns the split when Stripe cannot be reached', async () => {
    balanceThrows = true;
    const p = await svc.computePending();
    expect(p.stripeError).toMatch(/Stripe is down/);
    expect(p.stripeAvailable).toBeNull();
    // The split comes from our own records and is unaffected.
    expect(bucket(p, 'salesTaxSettled')).toBeCloseTo(3.27, 2);
  });

  it('counts only USD balances', async () => {
    balance = {
      available: [{ currency: 'usd', amount: 10000 }, { currency: 'eur', amount: 999999 }],
      pending: [],
    };
    const p = await svc.computePending();
    expect(Number(p.stripeAvailable)).toBeCloseTo(100, 2);
  });
});

describe('closing a period', () => {
  it('refuses to close an empty period', async () => {
    txRows = [];
    await expect(svc.closePeriod('admin_1')).rejects.toMatchObject({
      code: 'NOTHING_TO_RECONCILE',
    });
  });

  it('stores the figures rather than leaving them to be recomputed later', async () => {
    txRows = [sale()];
    await svc.closePeriod('admin_1');
    expect(Number(createdPeriod.salesTax)).toBeCloseTo(3.27, 2);
    expect(Number(createdPeriod.merchantHeld)).toBeCloseTo(43.35, 2);
    expect(Number(createdPeriod.platformFee)).toBeCloseTo(0.15, 2);
    expect(createdPeriod.transactionCount).toBe(1);
    expect(createdPeriod.closedByUserId).toBe('admin_1');
  });

  it('records who closed it and whether Relay was done', async () => {
    txRows = [sale()];
    await svc.closePeriod('admin_1', { relayTransfersDone: true, relayNote: 'ref 8812' });
    expect(createdPeriod.relayTransfersDone).toBe(true);
    expect(createdPeriod.relayNote).toBe('ref 8812');
  });

  it('carries the period boundary forward so nothing is counted twice', async () => {
    const cutoff = new Date('2026-12-20T00:00:00Z');
    lastPeriod = { periodEnd: cutoff, closedAt: cutoff };
    txRows = [sale()];
    await svc.closePeriod('admin_1');
    expect(createdPeriod.periodStart).toEqual(cutoff);
  });
});

describe('many sales', () => {
  it('adds up across a batch without drift', async () => {
    txRows = Array.from({ length: 100 }, () => sale());
    const p = await svc.computePending();
    expect(Number(p.grossCollected)).toBeCloseTo(5003, 2);
    expect(bucket(p, 'salesTaxSettled')).toBeCloseTo(327, 2);
    expect(bucket(p, 'merchantHeld')).toBeCloseTo(4335, 2);
    expect(bucket(p, 'platformFeeSettled')).toBeCloseTo(15, 2);
    expect(Math.abs(Number(p.unallocated))).toBeLessThan(0.01);
  });

  it('separates held from paid across a mixed batch', async () => {
    txRows = [
      ...Array.from({ length: 10 }, () => sale()),
      ...Array.from({ length: 5 }, () => sale({ merchantTransferId: 'tr_m' })),
    ];
    const p = await svc.computePending();
    expect(bucket(p, 'merchantHeld')).toBeCloseTo(433.5, 2);
    expect(Number(p.merchantPaid)).toBeCloseTo(216.75, 2);
  });
});


/**
 * A refund returns the buyer their tax and the platform fee as well as the
 * merchant's share. Treating either as payable before the window closes is how
 * a refund ends up funded from an account the money has already left.
 */
describe('the refund window', () => {
  it('holds tax and platform fee while a sale can still be refunded', async () => {
    txRows = [sale({ completedAt: REFUNDABLE })];
    const p = await svc.computePending();
    expect(bucket(p, 'salesTaxRefundable')).toBeCloseTo(3.27, 2);
    expect(bucket(p, 'platformFeeRefundable')).toBeCloseTo(0.15, 2);
    expect(bucket(p, 'salesTaxSettled')).toBe(0);
    expect(bucket(p, 'platformFeeSettled')).toBe(0);
  });

  it('offers nothing to Relay while every sale is still refundable', async () => {
    txRows = [sale({ completedAt: REFUNDABLE })];
    const p = await svc.computePending();
    expect(Number(p.movableToRelay)).toBe(0);
    expect(p.refundableTransactionCount).toBe(1);
  });

  it('releases them once the window has closed', async () => {
    txRows = [sale({ completedAt: SETTLED })];
    const p = await svc.computePending();
    expect(Number(p.movableToRelay)).toBeCloseTo(3.42, 2);
    expect(p.refundableTransactionCount).toBe(0);
  });

  it('keeps refundable amounts inside what must stay in Stripe', async () => {
    txRows = [sale({ completedAt: REFUNDABLE })];
    const p = await svc.computePending();
    // merchant 43.35 held + tax 3.27 + fee 0.15, all of it unmovable.
    expect(Number(p.mustStayInStripe)).toBeCloseTo(46.77, 2);
  });

  it('splits a batch straddling the window', async () => {
    txRows = [
      sale({ completedAt: SETTLED }),
      sale({ completedAt: SETTLED }),
      sale({ completedAt: REFUNDABLE }),
    ];
    const p = await svc.computePending();
    expect(bucket(p, 'salesTaxSettled')).toBeCloseTo(6.54, 2);
    expect(bucket(p, 'salesTaxRefundable')).toBeCloseTo(3.27, 2);
    expect(p.refundableTransactionCount).toBe(1);
    // Nothing is lost by the split: every dollar still lands somewhere.
    expect(Math.abs(Number(p.unallocated))).toBeLessThan(0.01);
  });

  it('treats a sale with no completion time as still refundable', async () => {
    // Conservative on purpose: an unknown date must not release money.
    txRows = [sale({ completedAt: null })];
    const p = await svc.computePending();
    expect(Number(p.movableToRelay)).toBe(0);
  });

  it('still stores the full tax and fee when the period closes', async () => {
    txRows = [sale({ completedAt: REFUNDABLE }), sale({ completedAt: SETTLED })];
    await svc.closePeriod('u1', { relayTransfersDone: false });
    // The stored record is the period's whole tax and fee, not just the
    // released part -- history must not depend on when it was looked at.
    expect(Number(createdPeriod.salesTax)).toBeCloseTo(6.54, 2);
    expect(Number(createdPeriod.platformFee)).toBeCloseTo(0.30, 2);
  });
});

describe('what the table tells you to do', () => {
  it('never marks merchant funds or card cost as payable', async () => {
    txRows = [sale({ completedAt: SETTLED })];
    const p = await svc.computePending();
    const statusOf = (k: string) => p.buckets.find((b) => b.key === k)!.status;
    expect(statusOf('merchantHeld')).toBe('STAYS_IN_STRIPE');
    expect(statusOf('cardCostRecovered')).toBe('ALREADY_GONE');
    expect(statusOf('nonprofitOwed')).toBe('STAYS_IN_STRIPE');
  });

  it('gives a Relay destination only to what is actually payable', async () => {
    txRows = [sale({ completedAt: SETTLED })];
    const p = await svc.computePending();
    for (const b of p.buckets) {
      if (b.status === 'MOVE_TO_RELAY') expect(b.destination).toBeTruthy();
      else expect(b.destination).toBeNull();
    }
  });

  it('never asks for more than the balance can release', async () => {
    txRows = [sale({ completedAt: SETTLED })];
    balance = { available: [{ currency: 'usd', amount: 4677 }], pending: [] };
    const p = await svc.computePending();
    expect(Number(p.stripeSurplus)).toBeGreaterThanOrEqual(Number(p.movableToRelay));
  });
});
