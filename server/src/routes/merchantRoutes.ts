import { Router } from 'express';
import * as merchantController from '../controllers/merchantController';
import * as inventoryController from '../controllers/inventoryController';
import { authenticateToken, authorizeRole } from '../middleware/authMiddleware';
import { requireVerified } from '../middleware/verifyMiddleware';
import { requireConfirmedEmail } from '../middleware/emailConfirmedMiddleware';

const router = Router();

// All routes require MERCHANT role
router.use(authenticateToken);
router.use(authorizeRole(['MERCHANT']));

router.get('/profile', merchantController.getProfile);
router.put('/profile', merchantController.updateProfile);

router.get('/listings', merchantController.getMyListings);
// requireVerified is organisation approval; requireConfirmedEmail is the member's
// own address. Both are needed to put something in front of shoppers.
//
// Delete is deliberately NOT gated on confirmation: taking your own listing down
// is the one action it would be perverse to block, and an unconfirmed merchant
// may well want to withdraw something while they sort the email out.
router.post('/listings', requireVerified, requireConfirmedEmail, merchantController.createListing);
router.put('/listings/:id', requireVerified, requireConfirmedEmail, merchantController.updateListing);
router.delete('/listings/:id', requireVerified, merchantController.deleteListing);

// Stock. Same rule as listings: a merchant reaches only their own items.
router.get('/inventory', inventoryController.list);
router.get('/inventory/history', inventoryController.history);
router.post('/inventory/import', requireVerified, inventoryController.importCounts);
router.post('/inventory/return/:transactionId', requireVerified, inventoryController.returnToStock);
router.get('/inventory/keys', inventoryController.keys);
router.post('/inventory/keys', requireVerified, requireConfirmedEmail, inventoryController.addKey);
router.delete('/inventory/keys/:id', inventoryController.removeKey);
router.put('/inventory/:id', requireVerified, inventoryController.updateItem);

router.get('/transactions', merchantController.getTransactionHistory);
router.get('/impact', merchantController.getImpactSummary);
router.get('/dashboard/metrics', merchantController.getDashboardMetrics);
router.get('/dashboard/revenue-chart', merchantController.getRevenueChartData);
router.get('/reports/financial', merchantController.getFinancialReport);
router.get('/reports/tax-summary', merchantController.getTaxSummary);
router.get('/bookings', merchantController.getBookings);
router.put('/bookings/:id/status', merchantController.updateBookingStatus);
router.get('/coop/deals', merchantController.getCoopDeals);
router.post('/coop/deals/:id/commit', merchantController.commitToCoopDeal);
router.get('/supply-chain/matches', merchantController.getSupplyChainMatches);
router.get('/benefits/programs', merchantController.getBenefitsPrograms);
router.post('/benefits/enroll', merchantController.enrollInBenefit);
router.get('/benefits/interest', merchantController.getBenefitInterest);
router.put('/benefits/interest', merchantController.saveBenefitInterest);
router.post('/stripe-setup', merchantController.setupStripe);
router.get('/stripe-status', merchantController.getStripeStatus);
// Clears a dead Stripe account id so onboarding can run again. Refuses while
// the stored account is still usable -- see the controller for why.
router.post('/stripe-reconnect', merchantController.reconnectStripe);

router.get('/availability', merchantController.getAvailability);
router.put('/availability', merchantController.updateAvailability);
router.post('/availability/blocks', merchantController.addBlock);
router.get('/schedule', merchantController.getSchedule);
router.get('/calendar/feed.ics', merchantController.getCalendarFeed);

// B2B restocking
router.post('/b2b/order', requireConfirmedEmail, merchantController.placeB2BOrder);

// In-person QR checkout
router.post('/qr-checkout', requireConfirmedEmail, merchantController.processQrCheckout);

// COGS suggestions from supply chain
router.get('/cogs-suggestions', merchantController.getCogsSuggestions);
router.put('/cogs-suggestions/:id', merchantController.respondToCogsSuggestion);

// Margin Copilot — AI-assisted pricing/margin advisor over the merchant's own data
router.get('/margin-copilot', merchantController.getMarginCopilot);

export default router;
