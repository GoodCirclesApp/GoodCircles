import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { authenticateToken, authorizeRole } from '../middleware/authMiddleware';
import * as waitlistController from '../controllers/waitlistController';

const router = Router();

const submitLimiter = rateLimit({
  windowMs: 60_000,
  max: 5,
  message: { error: 'Too many requests. Please try again in a minute.' },
  standardHeaders: true,
  legacyHeaders: false,
});

// Closed 30 Dec 2026 — answers 410 and points at enrollment. Kept mounted so
// an older cached page gets a clear reply instead of a 404.
router.post('/', submitLimiter, waitlistController.submitWaitlist);
router.get('/count', waitlistController.getCount);

// CDFI and municipal partners are activated by an admin after a meeting, so
// these record a request to meet rather than a place in a queue.
router.post('/briefing-request', submitLimiter, waitlistController.requestBriefing);

// Outside the launch area: record where the demand is, enroll nobody.
router.post('/interest', submitLimiter, waitlistController.recordInterest);

// The free nonprofit launch course and its certificate.
router.post('/course', submitLimiter, waitlistController.enrollInCourse);
router.get('/invite/:code', waitlistController.lookupInviteCode);
router.get('/admin/briefings', authenticateToken, authorizeRole(['PLATFORM', 'PLATFORM_VIEWER']), waitlistController.listBriefings);
router.patch('/admin/briefings/:id', authenticateToken, authorizeRole(['PLATFORM']), waitlistController.updateBriefing);
router.delete('/admin/briefings/:id', authenticateToken, authorizeRole(['PLATFORM']), waitlistController.deleteBriefing);
router.post('/admin/resend-confirm', authenticateToken, authorizeRole(['PLATFORM']), waitlistController.resendConfirmEmail);
router.get('/admin', authenticateToken, authorizeRole(['PLATFORM', 'PLATFORM_VIEWER']), waitlistController.listForAdmin);
router.get('/admin/overflow', authenticateToken, authorizeRole(['PLATFORM', 'PLATFORM_VIEWER']), waitlistController.listOverflow);
// Sends the early-access invite. PLATFORM only -- a read-only staff account
// must not be able to mail the whole waitlist. Pass { dryRun: true } first to
// see exactly who it would write to.
router.post('/admin/send-invites', authenticateToken, authorizeRole(['PLATFORM']), waitlistController.sendInvites);

export default router;
