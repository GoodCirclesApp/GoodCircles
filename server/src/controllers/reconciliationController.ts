import { Response } from 'express';
import { AuthRequest } from '../middleware/authMiddleware';
import { z } from 'zod';
import { toJson } from '../lib/decimalJson';
import * as svc from '../services/reconciliationService';

/**
 * Admin reconciliation endpoints.
 *
 * Mounted under the admin router, which already requires PLATFORM and blocks
 * PLATFORM_VIEWER on anything that changes state. The role check is repeated
 * here anyway: this reads the whole platform's money, and a handler that
 * depends on a router it does not control is one refactor away from exposure.
 */

const platformOnly = (req: AuthRequest, res: Response) => {
  if (req.user?.role !== 'PLATFORM') {
    res.status(403).json({ error: 'Platform access required.' });
    return false;
  }
  return true;
};

/** What is sitting unreconciled right now, split by purpose. */
export const getPending = async (req: AuthRequest, res: Response) => {
  if (!platformOnly(req, res)) return;
  try {
    const pending = await svc.computePending();
    res.json(toJson(pending));
  } catch (err: any) {
    res.status(err?.status ?? 500).json({ error: err?.message ?? 'Failed to compute.' });
  }
};

const closeSchema = z.object({
  relayTransfersDone: z.boolean().optional(),
  relayNote: z.string().max(2000).optional(),
});

/**
 * Close the period.
 *
 * Deliberately takes no amounts from the client. The figures are recomputed
 * server-side at the moment of writing, so a tab left open since this morning
 * cannot lock a period against numbers that have since changed.
 */
export const closePeriod = async (req: AuthRequest, res: Response) => {
  if (!platformOnly(req, res)) return;
  const parsed = closeSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid request.', detail: parsed.error.flatten() });
  }
  try {
    const period = await svc.closePeriod(req.user!.id, parsed.data);
    res.status(201).json(toJson(period));
  } catch (err: any) {
    res.status(err?.status ?? 500).json({ error: err?.message ?? 'Failed to close period.' });
  }
};

/** Previously closed periods, newest first. */
export const getHistory = async (req: AuthRequest, res: Response) => {
  if (!platformOnly(req, res)) return;
  try {
    res.json(toJson(await svc.listPeriods()));
  } catch (err: any) {
    res.status(500).json({ error: err?.message ?? 'Failed to load history.' });
  }
};

const relaySchema = z.object({ note: z.string().max(2000).optional() });

/** Record that the Relay transfers for a closed period were actually made. */
export const markRelayDone = async (req: AuthRequest, res: Response) => {
  if (!platformOnly(req, res)) return;
  const parsed = relaySchema.safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: 'Invalid request.' });
  // req.params is typed loosely enough to be string[]; a route param never is,
  // but narrow it rather than cast it away.
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  if (!id) return res.status(400).json({ error: 'Missing period id.' });
  try {
    const updated = await svc.markRelayDone(id, parsed.data.note);
    res.json(toJson(updated));
  } catch (err: any) {
    res.status(err?.code === 'P2025' ? 404 : 500)
      .json({ error: err?.code === 'P2025' ? 'Period not found.' : (err?.message ?? 'Failed.') });
  }
};
