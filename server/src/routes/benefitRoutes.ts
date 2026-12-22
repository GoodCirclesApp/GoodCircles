import { Router } from 'express';
import * as benefitController from '../controllers/benefitController';
import { authenticateToken, authorizeRole } from '../middleware/authMiddleware';

const router = Router();
router.use(authenticateToken);

router.get('/programs', benefitController.getPrograms);
router.post('/programs/:id/enroll', benefitController.enroll);
router.get('/merchant/eligibility', benefitController.getEligibility);
router.get('/merchant/:merchantId', benefitController.getMerchantBenefits);
router.get('/admin/stats', authorizeRole(['PLATFORM', 'PLATFORM_VIEWER']), benefitController.getAdminStats);

export default router;
