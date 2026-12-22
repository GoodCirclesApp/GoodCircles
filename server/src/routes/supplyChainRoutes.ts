import { Router } from 'express';
import * as supplyChainController from '../controllers/supplyChainController';
import { authenticateToken, authorizeRole } from '../middleware/authMiddleware';

const router = Router();

// This file had NO authentication of any kind. Every route took the merchant id
// from the URL or the request body, so anyone on the internet could read any
// merchant's suppliers and monthly spend, declare relationships against another
// merchant, and accept matches -- which writes cogsSuggestion rows against
// someone else's listings. The controller now also checks that the caller owns
// the merchant it was handed; the guard here is the outer fence.
router.use(authenticateToken);

router.post('/declare', supplyChainController.declareRelationship);
router.get('/matches/:merchantId', supplyChainController.getMatches);
router.get('/status/:merchantId', supplyChainController.getStatus);
router.get('/admin/overview', authorizeRole(['PLATFORM', 'PLATFORM_VIEWER']), supplyChainController.getAdminOverview);
router.post('/run-matching/:merchantId', supplyChainController.runMatching);
router.post('/matches/:matchId/accept', supplyChainController.acceptMatch);

export default router;
