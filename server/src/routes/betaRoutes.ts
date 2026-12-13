import { Router } from 'express';
import { authenticateToken } from '../middleware/authMiddleware';
import * as betaController from '../controllers/betaController';

const router = Router();

// Registration lives in authController.register for every role. The former
// /beta/register auto-verified organizations and granted $5,000; it is gone.

// Admin-only — reset beta transaction data
router.post('/reset-transactions', authenticateToken, betaController.resetBetaTransactions);

// Public — get current feature flags
router.get('/feature-flags', betaController.getFeatureFlags);

// Admin-only — update feature flags
router.put('/feature-flags', authenticateToken, betaController.updateFeatureFlag);

// Admin-only — activate Phase 3 features
router.post('/activate-phase-3', authenticateToken, betaController.activatePhase3);

export default router;
