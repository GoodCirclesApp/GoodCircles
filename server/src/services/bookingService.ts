import { prisma } from '../lib/prisma';
import { AvailabilityService } from './availabilityService';
import { TransactionService } from './transactionService';
import { releaseCheckout } from './inventoryService';
import { sendBookingEmail } from './emailService';
import { logger } from '../utils/logger';
import { describeAppointment, localInstant, storedDay } from '../utils/localTime';

/**
 * Service bookings, start to finish:
 *
 *   PENDING          the shopper asked
 *   CONFIRMED        the merchant said yes
 *   PAYMENT_PENDING  the work is done and the SHOPPER has been asked to pay
 *   COMPLETED        paid (set only by the payment webhook)
 *   CANCELLED        either side called it off; nothing was charged
 *
 * Payment used to open on the merchant's own screen, so the customer never had
 * a way to pay, and a second merchant screen marked jobs COMPLETED with no
 * payment at all. Now the shopper pays from their own account, and nothing but a
 * real payment completes a booking.
 */
const refuse = (message: string, statusCode = 409) => Object.assign(new Error(message), { statusCode });

const withPeople = {
  listing: { select: { name: true } },
  consumer: { select: { email: true, firstName: true, lastName: true, electedNonprofitId: true } },
  merchant: { select: { businessName: true, user: { select: { email: true } } } },
} as const;

/** Mail never decides whether a booking succeeds. */
const mail = (opts: Parameters<typeof sendBookingEmail>[0]) => {
  void sendBookingEmail(opts).catch((err) => logger.error('[Booking] email failed', { to: opts.to, detail: err?.message ?? String(err) }));
};

export class BookingService {
  static async createBooking(listingId: string, consumerId: string, day: string, time: string, durationMinutes: number) {
    const [listing, consumer] = await Promise.all([
      prisma.productService.findUnique({ where: { id: listingId }, include: { merchant: { select: { isVerified: true, userId: true } } } }),
      prisma.user.findUnique({ where: { id: consumerId }, select: { electedNonprofitId: true } }),
    ]);
    if (!listing || listing.type !== 'SERVICE' || !listing.isActive || !listing.merchant.isVerified) throw refuse('This service is no longer available.');
    if (listing.merchant.userId === consumerId) throw refuse('This is your own service, so you cannot book it.', 400);
    if (!consumer?.electedNonprofitId) throw refuse('Please choose the nonprofit you want to support before booking.', 400);
    const nonprofitId = consumer.electedNonprofitId;

    const booking = await prisma.$transaction(async (tx) => {
      // One at a time per merchant per day, so two people cannot take one slot.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`booking:${listing.merchantId}:${day}`}))`;
      if (!(await AvailabilityService.isSlotAvailable(listing.merchantId, day, time, durationMinutes, tx))) {
        throw refuse('That time has just been taken or is outside opening hours. Please choose another.');
      }
      const start = localInstant(day, time).getTime();
      const remindAt = [48, 2].map(h => new Date(start - h * 3600_000)).filter(d => d.getTime() > Date.now());
      return tx.booking.create({
        data: {
          listingId, consumerId, merchantId: listing.merchantId, nonprofitId,
          scheduledDate: new Date(`${day}T00:00:00Z`), scheduledTime: time, durationMinutes, status: 'PENDING',
          reminders: { create: remindAt.map(d => ({ remindAt: d, channel: 'EMAIL' })) },
        },
        include: withPeople,
      });
    });

    const when = describeAppointment(day, time);
    mail({
      to: booking.merchant.user.email, toName: booking.merchant.businessName,
      subject: `Booking request: ${booking.listing.name}, ${when}`, title: 'New booking request',
      lines: [`${booking.consumer.firstName ?? 'A neighbor'} would like to book ${booking.listing.name} on ${when}.`, 'Please confirm or decline it so they know where they stand.'],
      button: 'Answer the request',
    });
    const { consumer: _c, merchant: _m, ...plain } = booking;
    return plain;
  }

  static async confirmBooking(bookingId: string, merchantId: string) {
    const booking = await this.move(bookingId, { merchantId }, ['PENDING'], 'CONFIRMED', 'This booking has already been answered.');
    const when = describeAppointment(storedDay(booking.scheduledDate), booking.scheduledTime);
    mail({
      to: booking.consumer.email, toName: booking.consumer.firstName ?? 'Neighbor',
      subject: `Confirmed: ${booking.listing.name}, ${when}`, title: 'Your booking is confirmed',
      lines: [`${booking.merchant.businessName} will see you on ${when} for ${booking.listing.name}.`, 'You pay in the app once the work is done. If your plans change, please cancel as early as you can.'],
      button: 'See my booking',
    });
    return this.plain(booking);
  }

  /** The work is done: ask the shopper to pay. */
  static async completeBooking(bookingId: string, merchantId: string) {
    const booking = await this.move(bookingId, { merchantId }, ['CONFIRMED'], 'PAYMENT_PENDING', 'Only a confirmed booking can be finished.');
    mail({
      to: booking.consumer.email, toName: booking.consumer.firstName ?? 'Neighbor',
      subject: `Ready to pay: ${booking.listing.name} from ${booking.merchant.businessName}`, title: 'Your service is complete',
      lines: [`${booking.merchant.businessName} has finished ${booking.listing.name}.`, 'Please open Good Circles, choose Orders & Bookings in the menu, then Pay now. Your card is charged only when you do.'],
      button: 'Pay now',
    });
    return this.plain(booking);
  }

  /** A fresh payment page for the shopper. Safe to press again if they backed out. */
  static async payForBooking(bookingId: string, consumerId: string): Promise<string> {
    const booking = await prisma.booking.findFirst({
      where: { id: bookingId, consumerId },
      include: { consumer: { select: { discountMode: true, electedNonprofitId: true } } },
    });
    if (!booking) throw refuse('Booking not found.', 404);
    if (booking.status === 'COMPLETED') throw refuse('This booking is already paid. Thank you.');
    if (booking.status !== 'PAYMENT_PENDING') throw refuse('There is nothing to pay on this booking yet.');

    if (booking.transactionId) {
      const earlier = await releaseCheckout(booking.transactionId);
      if (earlier === 'paid') throw refuse('Your payment is still being confirmed. Please wait for the receipt before trying again.');
      if (earlier === 'unknown') throw refuse('We could not reach the card processor just now. You have not been charged. Please try again in a minute.', 503);
    }

    const result = await TransactionService.processTransaction({
      neighborId: consumerId,
      merchantId: booking.merchantId,
      productServiceId: booking.listingId,
      // Their choice today, in case they have changed it since booking.
      nonprofitId: booking.consumer.electedNonprofitId ?? booking.nonprofitId,
      paymentMethod: 'STRIPE',
      discountWaived: false,
      discountMode: (booking.consumer.discountMode as any) || 'PRICE_REDUCTION',
      bookingId,
    });
    await prisma.booking.update({ where: { id: bookingId }, data: { transactionId: result.transaction.id } });
    if (!result.stripeUrl) throw refuse('We could not open the payment page. You have not been charged. Please try again.', 503);
    return result.stripeUrl;
  }

  static async cancelBooking(bookingId: string, userId: string, role: string, reason: string) {
    const booking = await prisma.booking.findUnique({ where: { id: bookingId }, include: { merchant: { select: { userId: true } } } });
    const byMerchant = role === 'MERCHANT' && booking?.merchant.userId === userId;
    const byShopper = booking?.consumerId === userId;
    if (!booking || (!byMerchant && !byShopper)) throw refuse('Booking not found.', 404);

    // Once the work is done only the merchant can let the bill go.
    const from = byMerchant ? ['PENDING', 'CONFIRMED', 'PAYMENT_PENDING'] : ['PENDING', 'CONFIRMED'];
    if (!from.includes(booking.status)) throw refuse('This booking can no longer be cancelled.');
    if (booking.transactionId && (await releaseCheckout(booking.transactionId)) === 'paid') {
      throw refuse('This booking has just been paid. Use a refund instead.');
    }
    const cancelled = await this.move(bookingId, {}, from, 'CANCELLED', 'This booking can no longer be cancelled.', reason.slice(0, 500));
    const when = describeAppointment(storedDay(cancelled.scheduledDate), cancelled.scheduledTime);
    if (byMerchant) {
      mail({
        to: cancelled.consumer.email, toName: cancelled.consumer.firstName ?? 'Neighbor',
        subject: `Cancelled: ${cancelled.listing.name}, ${when}`, title: 'Your booking was cancelled',
        lines: [`${cancelled.merchant.businessName} is not able to take your booking for ${cancelled.listing.name} on ${when}. We are sorry for the change.`, 'You have not been charged. You are welcome to choose another time.'],
        button: 'Find another time',
      });
    } else {
      mail({
        to: cancelled.merchant.user.email, toName: cancelled.merchant.businessName,
        subject: `Cancelled: ${cancelled.listing.name}, ${when}`, title: 'A booking was cancelled',
        lines: [`${cancelled.consumer.firstName ?? 'Your customer'} cancelled ${cancelled.listing.name} on ${when}.`, 'That time is open for others to book again.'],
        button: 'See my schedule',
      });
    }
    return this.plain(cancelled);
  }

  /** Change status only from an expected one, so two taps or two people cannot both win. */
  private static async move(id: string, scope: { merchantId?: string }, from: string[], to: string, message: string, cancelReason?: string) {
    const moved = await prisma.booking.updateMany({
      where: { id, ...scope, status: { in: from } },
      data: { status: to, ...(cancelReason === undefined ? {} : { cancelReason }) },
    });
    if (moved.count === 0) {
      const exists = await prisma.booking.count({ where: { id, ...scope } });
      throw exists ? refuse(message) : refuse('Booking not found.', 404);
    }
    return prisma.booking.findUniqueOrThrow({ where: { id }, include: withPeople });
  }

  private static plain<T extends { consumer: unknown; merchant: unknown }>(b: T) {
    const { consumer: _c, merchant: _m, ...rest } = b;
    return rest;
  }

  /** Email everyone whose reminder is due. Each is claimed first, so none goes twice. */
  static async processReminders(): Promise<number> {
    const now = Date.now();
    const due = await prisma.bookingReminder.findMany({
      where: { sent: false, remindAt: { lte: new Date(now) } },
      include: { booking: { include: withPeople } },
      take: 200,
    });
    let sent = 0;
    for (const r of due) {
      const claimed = await prisma.bookingReminder.updateMany({ where: { id: r.id, sent: false }, data: { sent: true } });
      const b = r.booking;
      const day = storedDay(b.scheduledDate);
      if (claimed.count === 0 || b.status !== 'CONFIRMED' || localInstant(day, b.scheduledTime).getTime() <= now) continue;
      const when = describeAppointment(day, b.scheduledTime);
      mail({
        to: b.consumer.email, toName: b.consumer.firstName ?? 'Neighbor',
        subject: `Reminder: ${b.listing.name}, ${when}`, title: 'Your booking is coming up',
        lines: [`${b.merchant.businessName} is expecting you on ${when} for ${b.listing.name}.`, 'If you can no longer make it, please cancel so someone else can use the time.'],
        button: 'See my booking',
      });
      sent++;
    }
    return sent;
  }

  /** Everything a merchant still has to act on. Only what the screen needs about the customer. */
  static async getMerchantSchedule(merchantId: string) {
    const rows = await prisma.booking.findMany({
      where: { merchantId, status: { in: ['PENDING', 'CONFIRMED', 'PAYMENT_PENDING'] } },
      include: { listing: { select: { name: true } }, consumer: { select: { firstName: true, lastName: true } } },
      orderBy: [{ scheduledDate: 'asc' }, { scheduledTime: 'asc' }],
    });
    return rows.map(r => ({ ...r, listingName: r.listing.name, consumerName: [r.consumer.firstName, r.consumer.lastName].filter(Boolean).join(' ') || 'A neighbor' }));
  }
}
