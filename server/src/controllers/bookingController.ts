import { Response } from 'express';
import { prisma } from '../lib/prisma';
import { AuthRequest } from '../middleware/authMiddleware';
import { BookingService } from '../services/bookingService';
import { z } from 'zod';
import { logger } from '../utils/logger';

/** A reason the member can act on is passed through; anything else is ours, and is not shown. */
const failed = (res: Response, err: any) => {
  if (err?.statusCode) return res.status(err.statusCode).json({ error: String(err.message).replace(/^[A-Z_]+: /, '') });
  logger.error('[Booking] request failed', { detail: err?.stack ?? String(err) });
  res.status(500).json({ error: 'Something went wrong on our side. Nothing was changed or charged. Please try again.' });
};

const bookingSchema = z.object({
  listingId: z.string().uuid(),
  scheduledDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  scheduledTime: z.string().regex(/^\d{2}:\d{2}$/),
  durationMinutes: z.number().min(15).max(480)
});

/**
 * The bookings a member has made.
 *
 * useBookingStore has always called GET /bookings for a neighbour, and the
 * route did not exist -- bookingRoutes had a POST and three mutations and no
 * GET at all, so a neighbour's booking list 404'd on every load and could
 * never show anything. Shaped to match /merchant/schedule, which returns rows
 * with the listing name and the counterparty included, because the client
 * renders both lists through the same Booking type.
 */
export const listMyBookings = async (req: AuthRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const bookings = await prisma.booking.findMany({
      where: { consumerId: req.user.id },
      include: {
        listing: { select: { name: true } },
        merchant: { select: { businessName: true } },
      },
      orderBy: { scheduledDate: 'desc' },
    });
    res.json(bookings.map(b => ({ ...b, listingName: b.listing.name, merchantName: b.merchant.businessName })));
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
};

export const createBooking = async (req: AuthRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });

  try {
    const { listingId, scheduledDate, scheduledTime, durationMinutes } = bookingSchema.parse(req.body);
    const booking = await BookingService.createBooking(listingId, req.user.id, scheduledDate, scheduledTime, durationMinutes);
    res.status(201).json(booking);
  } catch (err: any) {
    if (err instanceof z.ZodError) return res.status(400).json({ error: err.issues });
    failed(res, err);
  }
};

export const confirmBooking = async (req: AuthRequest, res: Response) => {
  if (!req.user || req.user.role !== 'MERCHANT') return res.status(403).json({ error: 'Only merchants can confirm bookings' });

  try {
    const bookingId = req.params.id as string;
    // We need the merchant's internal ID, not the userId
    // But BookingService.confirmBooking expects merchantId (internal)
    // Let's fetch it or adjust BookingService to take userId
    // Actually, let's fetch it here for clarity
    
    const merchant = await prisma.merchant.findUnique({ where: { userId: req.user.id } });
    if (!merchant) return res.status(404).json({ error: 'Merchant profile not found' });

    const booking = await BookingService.confirmBooking(bookingId, merchant.id);
    res.json(booking);
  } catch (err: any) {
    failed(res, err);
  }
};

export const completeBooking = async (req: AuthRequest, res: Response) => {
  if (!req.user || req.user.role !== 'MERCHANT') return res.status(403).json({ error: 'Only merchants can complete bookings' });

  try {
    const bookingId = req.params.id as string;
    
    const merchant = await prisma.merchant.findUnique({ where: { userId: req.user.id } });
    if (!merchant) return res.status(404).json({ error: 'Merchant profile not found' });

    const booking = await BookingService.completeBooking(bookingId, merchant.id);
    res.json(booking);
  } catch (err: any) {
    failed(res, err);
  }
};

export const cancelBooking = async (req: AuthRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });

  try {
    const bookingId = req.params.id as string;
    const { reason } = z.object({ reason: z.string() }).parse(req.body);
    const booking = await BookingService.cancelBooking(bookingId, req.user.id, req.user.role, reason);
    res.json(booking);
  } catch (err: any) {
    if (err instanceof z.ZodError) return res.status(400).json({ error: err.issues });
    failed(res, err);
  }
};

/** The shopper pays for finished work. Returns the address of the payment page. */
export const payBooking = async (req: AuthRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });
  try {
    res.json({ checkoutUrl: await BookingService.payForBooking(req.params.id as string, req.user.id) });
  } catch (err: any) {
    failed(res, err);
  }
};
