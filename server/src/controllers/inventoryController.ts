import { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { AuthRequest } from '../middleware/authMiddleware';
import { logger } from '../utils/logger';
import * as inv from '../services/inventoryService';

/**
 * Two doors to the same counts.
 *
 * The merchant's own screens (signed in, role checked by merchantRoutes), and
 * the link for outside systems (a connection key). Every query is scoped to the
 * one merchant the session or key belongs to; no id in a request can widen that.
 */
type Handler = (merchantId: string, req: Request, res: Response) => Promise<unknown>;

const send = async (res: Response, work: () => Promise<unknown>) => {
  try {
    const body = await work();
    if (!res.headersSent) res.json(body);
  } catch (err: any) {
    if (err instanceof z.ZodError) return res.status(400).json({ error: err.issues[0]?.message ?? 'That could not be read.' });
    if (err?.code === 'P2002') return res.status(409).json({ error: 'You already use that item code on another item.' });
    if (err?.statusCode) return res.status(err.statusCode).json({ error: err.message });
    logger.error('[Inventory] request failed', { detail: err?.stack ?? String(err) });
    res.status(500).json({ error: 'Something went wrong on our side. Nothing was changed.' });
  }
};

const asMerchant = (h: Handler) => async (req: AuthRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });
  const m = await prisma.merchant.findUnique({ where: { userId: req.user.id }, select: { id: true } });
  if (!m) return res.status(404).json({ error: 'Merchant profile not found' });
  await send(res, () => h(m.id, req, res));
};

const MAX_ROWS = 2000;
const rowsSchema = z.array(z.object({
  sku: z.string().max(200).nullish(),
  name: z.string().max(500).nullish(),
  quantity: z.any(),
})).min(1, 'There are no rows to read.').max(MAX_ROWS, `Please send at most ${MAX_ROWS} rows at a time.`);

const itemSchema = z.object({
  count: z.number().int().min(0).max(inv.MAX_STOCK).optional(),
  trackStock: z.boolean().optional(),
  sku: z.string().trim().max(100).nullish(),
  lowStockAt: z.number().int().min(0).max(inv.MAX_STOCK).optional(),
});

export const list = asMerchant((merchantId) => inv.listInventory(merchantId));

export const updateItem = asMerchant(async (merchantId, req) => {
  const id = String(req.params.id);
  const data = itemSchema.parse(req.body);
  const found = await prisma.productService.findFirst({ where: { id, merchantId }, select: { type: true } });
  if (!found) throw Object.assign(new Error('Item not found.'), { statusCode: 404 });
  if (found.type !== 'PRODUCT') throw Object.assign(new Error('Services use your schedule instead of a stock count.'), { statusCode: 400 });
  // Turning counting on needs a number, or everything would instantly read as sold out.
  if (data.trackStock === true && data.count === undefined) {
    throw Object.assign(new Error('Enter how many you have to turn counting on.'), { statusCode: 400 });
  }
  await prisma.productService.update({
    where: { id },
    data: {
      ...(data.sku !== undefined ? { sku: data.sku || null } : {}),
      ...(data.lowStockAt !== undefined ? { lowStockAt: data.lowStockAt } : {}),
      ...(data.trackStock === false ? { trackStock: false } : {}),
    },
  });
  if (data.count !== undefined && data.trackStock !== false) {
    await inv.setCount({ merchantId, productServiceId: id, count: data.count, reason: 'COUNT' });
  }
  return inv.listInventory(merchantId);
});

export const importCounts = asMerchant(async (merchantId, req) => {
  const { rows, apply } = z.object({ rows: rowsSchema, apply: z.boolean().default(false) }).parse(req.body);
  const result = await inv.matchRows(merchantId, rows as inv.CountRow[]);
  if (apply) {
    for (const m of result.matched) {
      await inv.setCount({ merchantId, productServiceId: m.productServiceId, count: m.to, reason: 'IMPORT' });
    }
  }
  return { ...result, applied: apply };
});

export const history = asMerchant(async (merchantId, req) => {
  const productServiceId = typeof req.query.item === 'string' ? req.query.item : undefined;
  return prisma.stockMovement.findMany({
    where: { merchantId, productServiceId },
    orderBy: { createdAt: 'desc' },
    take: 100,
    select: { id: true, change: true, balanceAfter: true, reason: true, note: true, createdAt: true, productService: { select: { name: true } } },
  });
});

export const returnToStock = asMerchant(async (merchantId, req) => {
  await inv.returnToStock(merchantId, String(req.params.transactionId));
  return inv.listInventory(merchantId);
});

export const keys = asMerchant((merchantId) => inv.listKeys(merchantId));
export const addKey = asMerchant((merchantId, req) => inv.createKey(merchantId, String(req.body?.label ?? '')));
export const removeKey = asMerchant(async (merchantId, req) => {
  await inv.revokeKey(merchantId, String(req.params.id));
  return inv.listKeys(merchantId);
});

// ── The link for outside systems ─────────────────────────────────────────────

export const requireKey = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const [scheme, key] = String(req.headers.authorization ?? '').split(' ');
    const merchantId = scheme?.toLowerCase() === 'bearer' && key ? await inv.merchantForKey(key) : null;
    if (!merchantId) return res.status(401).json({ error: 'This connection key is missing, wrong or has been removed.' });
    res.locals.merchantId = merchantId;
    next();
  } catch (err) {
    next(err);
  }
};

const asLink = (h: Handler) => (req: Request, res: Response) => send(res, () => h(res.locals.merchantId as string, req, res));

export const linkStock = asLink(async (merchantId) => {
  const { items } = await inv.listInventory(merchantId);
  return { items: items.map(({ id, name, sku, trackStock, available, beingPaidFor }) => ({ id, sku, name, tracked: trackStock, available: trackStock ? available : null, beingPaidFor })) };
});

export const linkSetStock = asLink(async (merchantId, req) => {
  const body = z.object({ items: rowsSchema, countedAt: z.string().datetime({ offset: true }).optional() }).parse(req.body);
  const countedAt = body.countedAt ? new Date(body.countedAt) : undefined;
  const { matched, problems } = await inv.matchRows(merchantId, body.items as inv.CountRow[]);
  const updated = [];
  for (const m of matched) {
    const available = await inv.setCount({ merchantId, productServiceId: m.productServiceId, count: m.to, reason: 'LINK', countedAt });
    updated.push({ id: m.productServiceId, sku: m.sku, name: m.name, available });
  }
  return { updated, problems };
});

/** What sold here, so the other system can take it off its own count. No buyer details. */
export const linkSales = asLink(async (merchantId, req) => {
  const since = req.query.since === undefined ? new Date(Date.now() - 24 * 60 * 60 * 1000) : new Date(String(req.query.since));
  if (Number.isNaN(since.getTime())) throw Object.assign(new Error('since must be a date and time, like 2027-01-01T09:00:00Z.'), { statusCode: 400 });
  const rows = await prisma.transaction.findMany({
    where: { merchantId, status: { in: ['COMPLETED', 'REFUNDED'] }, completedAt: { gt: since } },
    orderBy: { completedAt: 'asc' },
    take: 500,
    select: { id: true, quantity: true, status: true, completedAt: true, productService: { select: { id: true, name: true, sku: true } } },
  });
  return {
    sales: rows.map(r => ({ id: r.id, itemId: r.productService.id, sku: r.productService.sku, name: r.productService.name, quantity: r.quantity, soldAt: r.completedAt, refunded: r.status === 'REFUNDED' })),
    more: rows.length === 500,
  };
});
