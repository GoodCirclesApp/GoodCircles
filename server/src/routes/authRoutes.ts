import { Router } from 'express';
import * as authController from '../controllers/authController';
import * as passwordReset from '../controllers/passwordResetController';
import * as emailVerification from '../controllers/emailVerificationController';
import { authenticateToken } from '../middleware/authMiddleware';

const router = Router();

router.post('/register', authController.register);
router.post('/login', authController.login);
router.post('/refresh', authController.refresh);
router.post('/logout', authController.logout);

// Self-service recovery. All three are unauthenticated by necessity — the
// member cannot sign in, which is the whole problem — so server.ts puts the
// strict auth rate limiter on each of them.
router.post('/forgot-password', passwordReset.forgotPassword);
router.get('/reset-password/validate', passwordReset.validateResetToken);
router.post('/reset-password', passwordReset.resetPassword);

// Email confirmation. verify-email is unauthenticated because the token is the
// proof; the other two need a signed-in member, so an unauthenticated resend
// cannot be used as a mailer or as an enumeration oracle.
router.get('/verify-email', emailVerification.verifyEmail);
router.post('/resend-verification', authenticateToken, emailVerification.resendVerification);
router.get('/verification-status', authenticateToken, emailVerification.verificationStatus);
router.get('/profile', authenticateToken, authController.getProfile);
router.put('/profile', authenticateToken, authController.updateProfile);

export default router;
