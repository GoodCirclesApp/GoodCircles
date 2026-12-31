import { describe, it, expect } from 'vitest';
import { localDay, localInstant, addDaysTo } from '../utils/localTime';

/**
 * Every sale has its own payout date: the 8th day after it was made. The one
 * exception is a new merchant's 7-day retainer, whose sales start their count
 * when it ends, which puts the first payment 14 days after the first sale.
 */
const { merchantPayoutDueAt } = await import('../services/transferService');
const at = (day: string, time = '12:00') => localInstant(day, time);
const paid = (sale: string, first = '2027-01-01', time?: string) => localDay(merchantPayoutDueAt(at(sale, time), at(first)));

describe('the 7 + 7 rolling payout', () => {
  it('matches the dates printed in the merchant agreement and guide', () => {
    expect(paid('2027-01-01')).toBe('2027-01-15');
    expect(paid('2027-01-07')).toBe('2027-01-15');
    expect(paid('2027-01-08')).toBe('2027-01-16');
    expect(paid('2027-01-09')).toBe('2027-01-17');
  });

  it('makes the first payment exactly 14 days after the first sale, whatever day that is', () => {
    for (let i = 0; i < 365; i++) {
      const first = addDaysTo('2027-01-01', i);
      expect(paid(first, first)).toBe(addDaysTo(first, 14));
    }
  });

  it('after the retainer pays every sale on its own 8th day, never in batches', () => {
    const paydays = new Set<string>();
    for (let i = 7; i < 365; i++) {
      const sale = addDaysTo('2027-01-01', i);
      expect(paid(sale)).toBe(addDaysTo(sale, 8));
      paydays.add(paid(sale));
    }
    expect(paydays.size).toBe(358);
  });

  it('goes by the Central calendar day, and holds across a clock change', () => {
    expect(paid('2027-02-07', '2027-01-01', '23:30')).toBe('2027-02-15');
    expect(paid('2027-02-08', '2027-01-01', '00:10')).toBe('2027-02-16');
    expect(merchantPayoutDueAt(at('2027-03-10'), at('2027-01-01')).toISOString()).toBe('2027-03-18T05:00:00.000Z');
  });
});
