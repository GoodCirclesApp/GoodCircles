import { Router } from 'express';
import * as coopController from '../controllers/coopController';
import { authenticateToken, authorizeRole } from '../middleware/authMiddleware';

const router = Router();

router.use(authenticateToken);

router.post('/cooperatives', coopController.formCooperative);
router.get('/cooperatives/:id', coopController.getCoopDetails);
router.post('/cooperatives/:id/join', coopController.joinCooperative);
// Computes and writes patronage dividends for an entire co-op from a surplus
// figure in the request body. Any authenticated member could post an arbitrary
// surplus; this is a staff operation.
router.post('/cooperatives/:id/patronage', authorizeRole(['PLATFORM']), coopController.calculatePatronage);
router.post('/cooperatives/:id/withdraw', coopController.withdrawMember);

export default router;
