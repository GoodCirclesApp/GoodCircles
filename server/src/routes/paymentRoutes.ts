import { Router } from 'express';
import * as paymentController from '../controllers/paymentController';
import { authenticateToken } from '../middleware/authMiddleware';
import { requireConfirmedEmail } from '../middleware/emailConfirmedMiddleware';
import express from 'express';

const router = Router();

// Webhook must use raw body (handled in server.ts)
router.post('/webhook', paymentController.handleWebhook);

// Authenticated routes
router.use(authenticateToken);
// Buying waits on confirmation. The seller's own confirmation is checked inside
// createCheckout, where the merchant for the cart is already resolved.
router.post('/checkout', requireConfirmedEmail, paymentController.createCheckout);

export default router;
