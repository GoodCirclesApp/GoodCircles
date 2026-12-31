import { Router } from 'express';
import * as bookingController from '../controllers/bookingController';
import { authenticateToken } from '../middleware/authMiddleware';
import { requireConfirmedEmail } from '../middleware/emailConfirmedMiddleware';

const router = Router();

router.use(authenticateToken);

router.get('/', bookingController.listMyBookings);
// Booking a service is buying it, so the same rule applies as at checkout.
router.post('/', requireConfirmedEmail, bookingController.createBooking);
router.put('/:id/confirm', bookingController.confirmBooking);
router.post('/:id/complete', bookingController.completeBooking);
router.put('/:id/cancel', bookingController.cancelBooking);
router.post('/:id/pay', requireConfirmedEmail, bookingController.payBooking);

export default router;
