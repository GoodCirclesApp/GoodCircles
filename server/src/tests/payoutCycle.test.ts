import { describe, it, expect } from 'vitest';
import { localDay, localInstant, addDaysTo } from '../utils/localTime';

/**
 *   Jan 1 - Jan 7   initial retainer: all funds held
 *   Jan 8           pay Jan 1 sales
 *   Jan 9           pay Jan 2 sales
 *
 * Every sale has its own payout date, counted from the day it was made.
 */
const { merchantPayoutDueAt } = await import('../services/transferService');
const paid = (sale: string, time = '12:00') => localDay(merchantPayoutDueAt(localInstant(sale, time)));

describe('the rolling payout', () => {
  it('follows the schedule Timothy set', () => {
    expect(paid('2027-01-01')).toBe('2027-01-08');
    expect(paid('2027-01-02')).toBe('2027-01-09');
    expect(paid('2027-01-07')).toBe('2027-01-14');
    expect(paid('2027-01-08')).toBe('2027-01-15');
  });

  it('pays nothing from January 1 through January 7', () => {
    const due = merchantPayoutDueAt(localInstant('2027-01-01', '00:01'));
    expect(due > localInstant('2027-01-07', '23:59')).toBe(true);
    expect(due <= localInstant('2027-01-08', '00:00')).toBe(true);
  });

  it('gives every day of the year its own payout date, never a batch', () => {
    const paydays = new Set<string>();
    for (let i = 0; i < 365; i++) {
      const sale = addDaysTo('2027-01-01', i);
      expect(paid(sale)).toBe(addDaysTo(sale, 7));
      paydays.add(paid(sale));
    }
    expect(paydays.size).toBe(365);
  });

  it('starts on any day, and a day with no sales is a day with no payout', () => {
    // First sale on a Wednesday, then gaps, then a long quiet spell.
    const sales = ['2027-01-20', '2027-01-23', '2027-01-24', '2027-03-02'];
    expect(sales.map((d) => paid(d))).toEqual(['2027-01-27', '2027-01-30', '2027-01-31', '2027-03-09']);
  });

  it('goes by the Central calendar day, and holds across a clock change', () => {
    expect(paid('2027-02-07', '23:30')).toBe('2027-02-14');
    expect(paid('2027-02-08', '00:10')).toBe('2027-02-15');
    expect(merchantPayoutDueAt(localInstant('2027-03-10', '12:00')).toISOString()).toBe('2027-03-17T05:00:00.000Z');
  });
});
