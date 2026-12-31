import { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { localInstant, weekdayOf } from '../utils/localTime';

type Db = Prisma.TransactionClient | typeof prisma;

const STEP_MINUTES = 30;
/** Every service is booked as an hour until listings carry their own length. */
export const DEFAULT_SERVICE_MINUTES = 60;

const toMinutes = (t: string) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
const toTime = (n: number) => `${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`;

/** An appointment that still takes up the merchant's time. */
export const OCCUPYING = ['PENDING', 'CONFIRMED', 'PAYMENT_PENDING', 'COMPLETED'];

export class AvailabilityService {
  /** Replace a merchant's weekly hours. */
  static async setWeeklyAvailability(merchantId: string, windows: { dayOfWeek: number, startTime: string, endTime: string }[]) {
    // One step: a failure part-way used to leave the merchant with no hours at all.
    return prisma.$transaction(async (tx) => {
      await tx.merchantAvailability.deleteMany({ where: { merchantId } });
      const created = [];
      for (const w of windows) {
        created.push(await tx.merchantAvailability.create({
          data: { merchantId, dayOfWeek: w.dayOfWeek, startTime: w.startTime, endTime: w.endTime, isActive: true },
        }));
      }
      return created;
    });
  }

  /** Add a one-off unavailable block */
  static async addBlock(merchantId: string, startDate: Date, endDate: Date, reason?: string) {
    return prisma.merchantBlock.create({ data: { merchantId, startDate, endDate, reason } });
  }

  /** Every start time on a day that leaves room for the whole appointment. */
  private static async openStarts(db: Db, merchantId: string, day: string, duration: number): Promise<(start: number) => boolean> {
    const [windows, bookings, blocks] = await Promise.all([
      db.merchantAvailability.findMany({ where: { merchantId, dayOfWeek: weekdayOf(day), isActive: true } }),
      db.booking.findMany({
        where: { merchantId, scheduledDate: new Date(`${day}T00:00:00Z`), status: { in: OCCUPYING } },
        select: { scheduledTime: true, durationMinutes: true },
      }),
      db.merchantBlock.findMany({
        where: { merchantId, startDate: { lt: localInstant(day, '23:59') }, endDate: { gt: localInstant(day, '00:00') } },
      }),
    ]);
    const now = Date.now();
    return (start) => {
      const end = start + duration;
      if (!windows.some(w => start >= toMinutes(w.startTime) && end <= toMinutes(w.endTime))) return false;
      if (bookings.some(b => { const s = toMinutes(b.scheduledTime); return start < s + b.durationMinutes && end > s; })) return false;
      const from = localInstant(day, toTime(start)).getTime();
      const to = from + duration * 60_000;
      if (from <= now) return false;
      return !blocks.some(b => from < b.endDate.getTime() && to > b.startDate.getTime());
    };
  }

  static async getAvailableSlots(listingId: string, day: string, duration = DEFAULT_SERVICE_MINUTES) {
    const listing = await prisma.productService.findUnique({ where: { id: listingId }, select: { merchantId: true, type: true } });
    if (!listing || listing.type !== 'SERVICE') throw new Error('Listing not found or is not a service');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(Date.parse(day))) return [];
    const open = await this.openStarts(prisma, listing.merchantId, day, duration);
    const slots: string[] = [];
    for (let t = 0; t + duration <= 24 * 60; t += STEP_MINUTES) if (open(t)) slots.push(toTime(t));
    return slots;
  }

  static async isSlotAvailable(merchantId: string, day: string, time: string, duration: number, db: Db = prisma) {
    return (await this.openStarts(db, merchantId, day, duration))(toMinutes(time));
  }
}
