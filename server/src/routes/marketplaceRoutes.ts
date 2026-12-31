import { Router } from 'express';
import * as marketplaceController from '../controllers/marketplaceController';
import { requireConfirmedEmail } from '../middleware/emailConfirmedMiddleware';
import { authenticateToken } from '../middleware/authMiddleware';

const router = Router();

router.get('/search', marketplaceController.searchMarketplace);
router.get('/categories', marketplaceController.getCategories);
// Public: real verified merchants for the neighbor-facing merchants section.
router.get('/merchants', marketplaceController.getFeaturedMerchants);
router.get('/orders', authenticateToken, marketplaceController.listOrders);
router.get('/listings/:id', marketplaceController.getListingDetail);
router.get('/listings/:id/availability', marketplaceController.getAvailability);

// Buying waits until the shopper's email address is confirmed: the receipt goes
// there, and it is the only way to reach them about the order.
router.post('/checkout', authenticateToken, requireConfirmedEmail, marketplaceController.checkout);
router.post('/checkout/:id/release', authenticateToken, marketplaceController.releaseMyCheckout);
router.get('/checkout/status', authenticateToken, marketplaceController.getCheckoutStatus);

export default router;
