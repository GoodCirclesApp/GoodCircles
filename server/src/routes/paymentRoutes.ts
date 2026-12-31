import { Router } from 'express';
import * as paymentController from '../controllers/paymentController';

const router = Router();

// Webhook must use raw body (handled in server.ts)
router.post('/webhook', paymentController.handleWebhook);

// There used to be a second way to buy here, POST /checkout. No screen called it,
// it charged no sales tax, and it skipped the merchant approval check. Every sale
// goes through POST /api/marketplace/checkout.

export default router;
