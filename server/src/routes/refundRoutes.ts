import { Router, Response } from 'express';
import { z } from 'zod';
import { authenticateToken, AuthRequest } from '../middleware/authMiddleware';
import { RefundService } from '../services/refundService';
import { returnToStock } from '../services/inventoryService';
import { writeAuditLog } from '../utils/auditLog';
import { logger } from '../utils/logger';

/**
 * Refunds, for the two parties who may issue them: the merchant who made the
 * sale, and Good Circles. RefundService decides which of those the caller is.
 */
const router = Router();
router.use(authenticateToken);

const fail = (res: Response, err: any, id: string) => {
  if (err instanceof z.ZodError) return res.status(400).json({ error: err.issues[0]?.message ?? 'Check the details and try again.' });
  const status = Number(err?.status || err?.statusCode);
  if (!status) {
    logger.error('[Refund] unexpected failure', { transactionId: id, detail: err?.message ?? String(err) });
    return res.status(500).json({ error: 'The refund could not be completed. Check whether it shows as refunded before trying again.' });
  }
  res.status(status).json({ error: err.message, code: err.code, shortfall: err.shortfall });
};

const body = z.object({
  reason: z.string({ error: 'Say why you are refunding this.' }).trim().min(3, 'Say why you are refunding this.').max(300, 'Keep the reason under 300 characters.'),
  restock: z.boolean().optional(),
  acknowledgeShortfall: z.boolean().optional(),
});

/** Who gets what, before anyone presses the button. */
router.get('/:transactionId/refund-preview', async (req: AuthRequest, res: Response) => {
  const id = String(req.params.transactionId);
  try { res.json(await RefundService.preview(id, req.user!.id, req.user!.role)); }
  catch (err) { fail(res, err, id); }
});

router.post('/:transactionId/refund', async (req: AuthRequest, res: Response) => {
  const id = String(req.params.transactionId);
  const user = req.user!;
  try {
    const { reason, restock, acknowledgeShortfall } = body.parse(req.body ?? {});
    const refund: any = await RefundService.refundTransaction(id, user.id, user.role, reason, acknowledgeShortfall === true);
    await writeAuditLog(user.id, 'REFUND_TRANSACTION', id, `role=${user.role}; reason=${reason}`);

    // The money has moved by now. A stock count that will not update is worth
    // saying, but it must never make a finished refund look like a failed one.
    let restocked = 0;
    let restockError: string | null = null;
    if (restock && user.role === 'MERCHANT') {
      try { restocked = await returnToStock(refund.merchantId, id); }
      catch (err: any) { restockError = err?.message ?? 'The stock count could not be updated.'; }
    }
    res.status(201).json({
      success: true, refunded: Number(refund.neighborRefund), restocked, restockError,
      // How the money is recovered is the platform's business, not the merchant's.
      ...(user.role === 'PLATFORM' ? { merchantReversalFailed: refund.merchantReversalFailed, merchantReversalError: refund.merchantReversalError, shortfallWarning: refund.shortfallWarning } : {}),
    });
  } catch (err) { fail(res, err, id); }
});

export default router;
