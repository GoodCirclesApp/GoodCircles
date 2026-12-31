import { Router } from 'express';
import * as adminController from '../controllers/adminController';
import * as catalogMetricsController from '../controllers/catalogMetricsController';
import * as emailDiagnosticsController from '../controllers/emailDiagnosticsController';
import * as totpController from '../controllers/totpController';
import * as reconciliationController from '../controllers/reconciliationController';
import { authenticateToken, authorizeRole, blockViewOnly, AuthRequest } from '../middleware/authMiddleware';
import { Response, NextFunction } from 'express';

const router = Router();
router.use(authenticateToken);
// Defense-in-depth (compliance audit D6): every handler already checks
// role === 'PLATFORM', but gate the whole router so a future handler that
// forgets the check is not silently exposed. PLATFORM_VIEWER kept for read-only.
router.use(authorizeRole(['PLATFORM', 'PLATFORM_VIEWER']));

// Two-factor setup, mounted BEFORE the view-only block on purpose.
//
// Every handler here acts on req.user.id alone, so the only account a caller can
// ever enrol or disable is their own. A PLATFORM_VIEWER can read every member's
// record, so they need a second factor at least as much as a PLATFORM account
// does — blocking them from protecting themselves would be the wrong reading of
// "view-only". There is deliberately no route for changing anyone else's.
router.get('/totp/status', totpController.getStatus);
router.post('/totp/begin', totpController.begin);
router.post('/totp/confirm', totpController.confirm);
router.post('/totp/disable', totpController.disable);

// Block PLATFORM_VIEWER on all state-changing requests
router.use((req: AuthRequest, res: Response, next: NextFunction) => {
  if (req.method !== 'GET' && req.user?.role === 'PLATFORM_VIEWER') {
    return res.status(403).json({ error: 'View-only account. This action is not permitted.' });
  }
  next();
});

// Stats & overview
// ── Reconciliation ───────────────────────────────────────────────────────
// Splitting the Stripe balance by whose money it is. GETs are readable by a
// viewer; closing a period and marking Relay transfers are state changes and
// are blocked for PLATFORM_VIEWER by the guard above.
router.get('/reconciliation/pending', reconciliationController.getPending);
router.get('/reconciliation/history', reconciliationController.getHistory);
router.post('/reconciliation/close', reconciliationController.closePeriod);
router.post('/reconciliation/:id/relay-done', reconciliationController.markRelayDone);

router.get('/stats', adminController.getStats);
router.get('/financials', adminController.getFinancialOverview);
router.get('/system-health', adminController.getSystemHealth);
router.get('/disk-usage', adminController.getDiskUsage);

// User management
router.get('/users', adminController.getUsers);
router.get('/users/:userId', adminController.getUserDetail);
router.put('/users/:userId/status', adminController.updateUserStatus);
router.put('/users/:userId', adminController.editUser);
router.post('/users/:userId/reset-password', adminController.resetUserPassword);
// Support path for a member whose confirmation email never arrived. Correcting a
// typo'd address goes through PUT /users/:userId, which now clears the old
// confirmation; this sends the new link. Neither marks an address confirmed.
router.post('/users/:userId/resend-confirmation', adminController.resendUserConfirmation);
router.post('/users/:userId/credits', adminController.issueCredits);
// Right-to-erasure actioned by an admin, for a request that came in by email
// from someone who cannot sign in to do it themselves. Destructive and not
// reversible; the handler requires an explicit confirm and a reason, and
// refuses to target an administrator account or the caller's own.
router.post('/users/:userId/anonymize', adminController.anonymizeUserAccount);

// Admin self-service
router.post('/change-password', adminController.changeAdminPassword);

// Feature flags
router.get('/flags', adminController.getFeatureFlags);
router.post('/flags', adminController.updateFeatureFlag);

// Audit log
router.get('/audit-log', adminController.getAuditLog);

// Error monitor (in-house error logging)
router.get('/error-logs', adminController.getErrorLogs);
router.post('/error-logs/:id/resolve', adminController.resolveErrorLog);
router.post('/error-logs/clear', adminController.clearErrorLogs);

// Local Dollar Graph
router.get('/local-dollar-graph', adminController.getLocalDollarGraph);
router.post('/local-dollar-graph/reconcile', adminController.reconcileLocalDollarGraph);

// Transactions
router.get('/transactions', adminController.getTransactions);
// Refunds go through /api/transactions/:id/refund, the same door merchants use.

// Demo reset
router.post('/demo/reset', adminController.adminResetDemo);

// Cooperatives & community fund
router.get('/cooperatives', adminController.getCooperatives);
router.get('/benefits/interest-totals', adminController.getBenefitInterestTotals);
router.get('/wallets/audit', adminController.auditWallets);
router.get('/community-fund', adminController.getCommunityFundOversight);
router.get('/municipal-partners', adminController.getMunicipalPartners);
router.get('/data-coop', adminController.getDataCoopStatus);

// Price sentinel
router.get('/sentinel-flags', adminController.getSentinelFlags);
// Read-only by design: no admin route writes a merchant's cost of goods.
router.get('/cogs/flags', adminController.getCogsFlags);
// What the platform owes nonprofits in referral bonuses. Read-only.
router.get('/referrals/summary', adminController.getReferralSummary);
router.get('/referrals/payouts/owed', adminController.getOwedReferralPayouts);
// blockViewOnly: recording a payment is spending, not viewing.
router.post('/referrals/payouts/:id/mark-paid', blockViewOnly, adminController.markReferralPayoutPaid);
router.post('/sentinel-flags/:flagId/resolve', adminController.resolveSentinelFlag);

// Nonprofits
router.get('/nonprofits/pending', adminController.getPendingNonprofits);
router.post('/nonprofits/:nonprofitId/verify', adminController.verifyNonprofitOverride);

// Merchant review. An unapproved merchant is invisible in the marketplace and
// cannot take payment, so this queue is the only path to trading.
router.get('/merchants/pending', adminController.getPendingMerchants);
router.post('/merchants/:merchantId/approve', adminController.approveMerchant);
router.post('/merchants/:merchantId/decline', adminController.declineMerchant);
router.post('/nonprofits/:nonprofitId/revoke-verification', adminController.revokeNonprofitVerification);

// IRS data
router.post('/irs/clear', adminController.clearIrsData);

// CDFI partner management
router.get('/cdfi', adminController.getCdfiApplicants);
router.post('/cdfi/:cdfiId/activate', adminController.activateCdfiPartner);
router.post('/cdfi/:cdfiId/deactivate', adminController.deactivateCdfiPartner);

// Catalog import COGS monitoring (feeds CatalogMonitorDashboard). Read-only:
// dismissing an alert needs a persisted flag on CatalogImport, which is a
// migration that has not been raised yet, so there is no resolve endpoint and the
// dashboard's resolve control is disabled.
router.get('/catalog/metrics', catalogMetricsController.getCatalogMetrics);

// Email deliverability: see who is blocked and why, and clear a block.
// A hard bounce or spam complaint suppresses an address permanently and
// silently, so without these there is no way to find out why mail stopped.
router.get('/email/suppressions', emailDiagnosticsController.getSuppressions);
router.get('/email/deliverability', emailDiagnosticsController.getDeliverability);
router.delete('/email/suppressions/:address', emailDiagnosticsController.deleteSuppression);
// Recover webhook events that failed while the service was unreachable.
// Dry run by default; pass confirm: true in the body to actually replay.
router.get('/email/webhooks', emailDiagnosticsController.getWebhooks);
router.post('/email/replay-failed', emailDiagnosticsController.replayFailedWebhookEvents);
// Reconcile our inbound table against Resend's own record of received mail.
// Recovers a whole outage, including mail that never got a webhook attempt.
router.post('/email/backfill-inbound', emailDiagnosticsController.backfillInbound);

export default router;
