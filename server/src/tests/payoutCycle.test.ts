import { describe, it, expect } from 'vitest';
import { localDay, localInstant, addDaysTo } from '../utils/localTime';

/**
 * The 7 + 7 rolling pay cycle: 14 days to the first payment, counted from the
 * merchant's first sale, then one payment every 7 days. It is the merchant's own
 * cycle, not a fixed day of the week.
 */
const { merchantPayoutDueAt } = await import('../services/transferService');
const at = (day: string, time = '12:00') => localInstant(day, time);
const paid = (sale: string, first = '2027-01-01', time?: string) => localDay(merchantPayoutDueAt(at(sale, time), at(first)));

describe('the 7 + 7 pay cycle', () => {
  it('matches the example in the merchant agreement and guide', () => {
    expect([paid('2027-01-01'), paid('2027-01-07'), paid('2027-01-08'), paid('2027-01-14'), paid('2027-01-15')])
      .toEqual(['2027-01-15', '2027-01-15', '2027-01-22', '2027-01-22', '2027-01-29']);
  });

  it('makes the first payment exactly 14 days after the first sale, whatever weekday that is', () => {
    for (let i = 0; i < 365; i++) {
      const first = addDaysTo('2027-01-01', i);
      expect(paid(first, first)).toBe(addDaysTo(first, 14));
    }
  });

  it('then pays every 7 days, never sooner than 8 days after a sale or later than 14', () => {
    const paydays = new Set<string>();
    for (let i = 0; i < 365; i++) {
      const sale = addDaysTo('2027-01-01', i);
      const wait = (Date.parse(paid(sale)) - Date.parse(sale)) / 86400_000;
      expect(wait).toBeGreaterThanOrEqual(8);
      expect(wait).toBeLessThanOrEqual(14);
      paydays.add(paid(sale));
    }
    const days = [...paydays];
    for (let i = 1; i < days.length; i++) expect(days[i]).toBe(addDaysTo(days[i - 1], 7));
  });

  it('goes by the Central calendar day, and holds across a clock change', () => {
    expect(paid('2027-01-07', '2027-01-01', '23:30')).toBe('2027-01-15');
    expect(paid('2027-01-08', '2027-01-01', '00:10')).toBe('2027-01-22');
    expect(merchantPayoutDueAt(at('2027-03-05'), at('2027-03-05')).toISOString()).toBe('2027-03-19T05:00:00.000Z');
  });
});
