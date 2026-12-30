import { Router } from 'express';
import { authenticateToken, authorizeRole } from '../middleware/authMiddleware';
import * as betaController from '../controllers/betaController';

const router = Router();

// Every route here is admin-only, so the check sits on the router: a route added
// later cannot forget it.
router.use(authenticateToken, authorizeRole(['PLATFORM']));

// Registration lives in authController.register for every role. The former
// /beta/register auto-verified organizations and granted $5,000; it is gone.

// Admin-only — reset beta transaction data
router.post('/reset-transactions', betaController.resetBetaTransactions);

// Admin-only. This was mounted without authenticateToken while its handler
// requires role === 'PLATFORM', so req.user was always undefined and it
// returned 403 to everyone, including admins. Not public — just unreachable.
router.get('/feature-flags', betaController.getFeatureFlags);

// Admin-only — update feature flags
router.put('/feature-flags', betaController.updateFeatureFlag);

// Admin-only — activate Phase 3 features
router.post('/activate-phase-3', betaController.activatePhase3);

export default router;
