import { Router } from 'express';
import * as authController from '../controllers/authController';
import * as passwordReset from '../controllers/passwordResetController';
import { authenticateToken } from '../middleware/authMiddleware';

const router = Router();

router.post('/register', authController.register);
router.post('/login', authController.login);
router.post('/refresh', authController.refresh);

// Self-service recovery. All three are unauthenticated by necessity — the
// member cannot sign in, which is the whole problem — so server.ts puts the
// strict auth rate limiter on each of them.
router.post('/forgot-password', passwordReset.forgotPassword);
router.get('/reset-password/validate', passwordReset.validateResetToken);
router.post('/reset-password', passwordReset.resetPassword);
router.get('/profile', authenticateToken, authController.getProfile);
router.put('/profile', authenticateToken, authController.updateProfile);

export default router;
