import { describe, it, expect } from 'vitest';

/**
 * Weekly payout cycles, held-first-period style.
 *
 * What matters here is not that the arithmetic runs but that no sale is ever
 * payable sooner than a week, and that every sale in one week is paid on the
 * same day. A sale that slips out early is money gone before its refund can be
 * netted against anything.
 */
const svc = await import('../services/transferService');
const { merchantPayoutDueAt, cycleStartFor } = svc;

const DAY = 86400_000;
const at = (y: number, m: number, d: number, h = 12) => new Date(y, m - 1, d, h);
const daysBetween = (a: Date, b: Date) => (b.getTime() - a.getTime()) / DAY;

describe('cycle boundaries', () => {
  it('starts the week on Monday by default', () => {
    // Wed 30 Dec 2026 sits in the week beginning Mon 28 Dec.
    expect(cycleStartFor(at(2026, 12, 30)).getDay()).toBe(1);
    expect(cycleStartFor(at(2026, 12, 30)).getDate()).toBe(28);
  });

  it('treats a Monday as the first day of its own cycle, not the last of the previous one', () => {
    const mon = at(2027, 1, 4);
    expect(cycleStartFor(mon).getDate()).toBe(4);
  });

  it('puts a Sunday in the week that began six days earlier', () => {
    expect(cycleStartFor(at(2027, 1, 3)).getDate()).toBe(28);
  });

  it('starts the cycle at midnight, so a late sale is not pushed a week out', () => {
    const s = cycleStartFor(at(2026, 12, 30, 23));
    expect([s.getHours(), s.getMinutes(), s.getSeconds()]).toEqual([0, 0, 0]);
  });
});

describe('when a sale becomes payable', () => {
  it('never pays sooner than a full week', () => {
    // Every day of a year: the floor is what protects the netting.
    for (let i = 0; i < 365; i++) {
      const sale = new Date(at(2027, 1, 1).getTime() + i * DAY);
      expect(daysBetween(sale, merchantPayoutDueAt(sale))).toBeGreaterThanOrEqual(7);
    }
  });

  it('never holds longer than a fortnight', () => {
    for (let i = 0; i < 365; i++) {
      const sale = new Date(at(2027, 1, 1).getTime() + i * DAY);
      expect(daysBetween(sale, merchantPayoutDueAt(sale))).toBeLessThanOrEqual(14);
    }
  });

  it('pays every sale in one week on the same day', () => {
    const week = [28, 29, 30, 31].map((d) => at(2026, 12, d))
      .concat([1, 2, 3].map((d) => at(2027, 1, d)));
    const dues = new Set(week.map((s) => merchantPayoutDueAt(s).getTime()));
    expect(dues.size).toBe(1);
  });

  it('pays the following week on the following payout day, exactly seven days later', () => {
    const a = merchantPayoutDueAt(at(2026, 12, 30));
    const b = merchantPayoutDueAt(at(2027, 1, 6));
    expect(daysBetween(a, b)).toBe(7);
  });

  it('always falls due on the cycle start day', () => {
    for (let i = 0; i < 60; i++) {
      const sale = new Date(at(2027, 1, 1).getTime() + i * DAY);
      expect(merchantPayoutDueAt(sale).getDay()).toBe(1);
    }
  });

  it('holds a launch-day sale until the eleventh', () => {
    const due = merchantPayoutDueAt(at(2027, 1, 1));
    expect(due.getMonth()).toBe(0);
    expect(due.getDate()).toBe(11);
  });

  it('gives a merchant their first week back only after a second week has run', () => {
    // The held-first-period promise: first sale waits out an extra cycle.
    const firstSale = at(2027, 1, 4);           // Monday, start of their first week
    const due = merchantPayoutDueAt(firstSale);
    // Two whole cycles from the start of the week the sale fell in: their first
    // week closes, then a second runs before the money moves.
    expect(daysBetween(cycleStartFor(firstSale), due)).toBe(14);
    // And from the sale itself it is still the better part of a fortnight.
    expect(daysBetween(firstSale, due)).toBeGreaterThan(13);
  });
});
