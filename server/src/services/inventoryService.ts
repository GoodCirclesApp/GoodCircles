import crypto from 'crypto';
import { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { getStripe } from './stripeService';
import { logger } from '../utils/logger';

/**
 * Stock counts that cannot oversell.
 *
 * `stockQuantity` is what is available to sell NOW. Units leave it the moment a
 * shopper is sent to pay, not when the payment lands, so two people can never
 * both be paying for the last one. If the payment does not happen the units come
 * back, and only after Stripe confirms the payment page is closed: releasing on
 * a timer alone would let someone pay for a unit already resold.
 *
 * Products with trackStock off are unaffected by everything here.
 */

type Db = Prisma.TransactionClient;
export type CountReason = 'COUNT' | 'IMPORT' | 'LINK';

/** Stripe's minimum lifetime for a payment page is 30 minutes. */
export const CHECKOUT_HOLD_MINUTES = 31;
export const MAX_STOCK = 1_000_000;
const MAX_COUNT_AGE_MS = 7 * 24 * 60 * 60 * 1000;

const refuse = (message: string, statusCode: number, details: object = {}) =>
  Object.assign(new Error(message), { statusCode, ...details });

export function parseCount(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 0 || raw > MAX_STOCK) {
    throw refuse('A stock count must be a whole number, zero or more.', 400);
  }
  return raw;
}

/** What a shopper may know. The exact count stays private until it is nearly gone. */
export function publicStock(p: { trackStock: boolean; stockQuantity: number }) {
  if (!p.trackStock) return { soldOut: false, left: null };
  return { soldOut: p.stockQuantity <= 0, left: p.stockQuantity <= 5 ? Math.max(0, p.stockQuantity) : null };
}

/** Remove the merchant's private stock fields from a row about to go to a shopper. */
export function withPublicStock<T extends { trackStock: boolean; stockQuantity: number }>(row: T) {
  const { trackStock, stockQuantity, lowStockAt: _l, sku: _s, ...rest } = row as T & { lowStockAt?: number; sku?: string | null };
  return { ...rest, stock: publicStock({ trackStock, stockQuantity }) };
}

/**
 * Take units for a sale. One conditional UPDATE, so it is the database that
 * decides who gets the last one, however many ask at once.
 */
export async function holdStock(
  tx: Db,
  product: { id: string; merchantId: string; name: string; trackStock: boolean },
  transactionId: string,
  quantity: number,
): Promise<void> {
  if (!product.trackStock) return;
  const taken = await tx.productService.updateMany({
    where: { id: product.id, trackStock: true, stockQuantity: { gte: quantity } },
    data: { stockQuantity: { decrement: quantity } },
  });
  const now = await tx.productService.findUniqueOrThrow({
    where: { id: product.id },
    select: { stockQuantity: true, trackStock: true },
  });
  if (taken.count === 0) {
    if (!now.trackStock) return; // turned off a moment ago
    throw refuse(
      now.stockQuantity <= 0
        ? `${product.name} has just sold out. You have not been charged.`
        : `Only ${now.stockQuantity} of ${product.name} left. Please lower the quantity and try again. You have not been charged.`,
      409,
      { code: 'OUT_OF_STOCK' },
    );
  }
  await tx.transaction.update({ where: { id: transactionId }, data: { stockHeld: quantity } });
  await tx.stockMovement.create({
    data: {
      productServiceId: product.id, merchantId: product.merchantId, change: -quantity,
      balanceAfter: now.stockQuantity, reason: 'HELD', transactionId,
    },
  });
}

/** Give a sale's units back, at most once. */
async function returnUnits(tx: Db, transactionId: string, reason: 'RELEASED' | 'RETURNED', status: string): Promise<number> {
  const sale = await tx.transaction.findUniqueOrThrow({
    where: { id: transactionId },
    select: { stockHeld: true, productServiceId: true, merchantId: true },
  });
  if (sale.stockHeld <= 0) return 0;
  const claimed = await tx.transaction.updateMany({
    where: { id: transactionId, status, stockHeld: sale.stockHeld },
    data: { stockHeld: 0 },
  });
  if (claimed.count === 0) return 0;
  const after = await tx.productService.update({
    where: { id: sale.productServiceId },
    data: { stockQuantity: { increment: sale.stockHeld } },
    select: { stockQuantity: true },
  });
  await tx.stockMovement.create({
    data: {
      productServiceId: sale.productServiceId, merchantId: sale.merchantId, change: sale.stockHeld,
      balanceAfter: after.stockQuantity, reason, transactionId,
    },
  });
  return sale.stockHeld;
}

/**
 * Close an unpaid checkout and put its units back.
 *
 * 'paid'    the shopper did pay. Nothing is released; the webhook settles it.
 * 'unknown' Stripe could not be reached. Nothing is released; the sweep retries.
 */
export async function releaseCheckout(transactionId: string): Promise<'released' | 'paid' | 'unknown' | 'closed'> {
  const sale = await prisma.transaction.findUnique({
    where: { id: transactionId },
    select: { status: true, stripeCheckoutSessionId: true },
  });
  if (!sale || sale.status !== 'PENDING') return 'closed';

  if (sale.stripeCheckoutSessionId) {
    let state: string | null | undefined;
    try {
      state = (await getStripe().checkout.sessions.expire(sale.stripeCheckoutSessionId)).status;
    } catch {
      // Refused because it is already finished one way or the other, or
      // unreachable. Ask which rather than assume.
      try {
        state = (await getStripe().checkout.sessions.retrieve(sale.stripeCheckoutSessionId)).status;
      } catch (err: any) {
        logger.warn('[Inventory] could not confirm a checkout is closed; units stay held', {
          transactionId, detail: err?.message ?? String(err),
        });
        return 'unknown';
      }
    }
    if (state === 'complete') return 'paid';
    if (state !== 'expired') return 'unknown';
  }

  return prisma.$transaction(async (tx) => {
    const closed = await tx.transaction.updateMany({
      where: { id: transactionId, status: 'PENDING' },
      data: { status: 'ABANDONED' },
    });
    if (closed.count === 0) return 'closed' as const;
    await returnUnits(tx, transactionId, 'RELEASED', 'ABANDONED');
    return 'released' as const;
  });
}

/**
 * Before a shopper starts paying, close any earlier unpaid attempt of theirs at
 * the same item. Otherwise pressing the browser's back button and trying again
 * would find the last one "sold out" to the very person holding it.
 */
export async function releaseOwnEarlierAttempts(neighborId: string, productServiceId: string): Promise<void> {
  const earlier = await prisma.transaction.findMany({
    where: { neighborId, productServiceId, status: 'PENDING', stockHeld: { gt: 0 } },
    select: { id: true },
  });
  for (const { id } of earlier) {
    if ((await releaseCheckout(id)) === 'paid') {
      throw refuse(
        'Your earlier payment for this item is still being confirmed. Please wait for the receipt before ordering again.',
        409,
      );
    }
  }
}

/** Safety net: shoppers who closed the tab. Runs every few minutes. */
export async function sweepExpiredHolds(): Promise<number> {
  const stale = await prisma.transaction.findMany({
    where: {
      status: 'PENDING',
      stockHeld: { gt: 0 },
      createdAt: { lt: new Date(Date.now() - (CHECKOUT_HOLD_MINUTES + 2) * 60_000) },
    },
    select: { id: true },
    orderBy: { createdAt: 'asc' },
    take: 200,
  });
  let released = 0;
  for (const { id } of stale) {
    try {
      if ((await releaseCheckout(id)) === 'released') released++;
    } catch (err: any) {
      logger.error('[Inventory] releasing a hold failed', { transactionId: id, detail: err?.message ?? String(err) });
    }
  }
  return released;
}

/** Units being paid for right now, per product. */
async function heldNow(db: Db | typeof prisma, productIds: string[]): Promise<Map<string, number>> {
  const rows = await db.transaction.groupBy({
    by: ['productServiceId'],
    where: { productServiceId: { in: productIds }, status: 'PENDING', stockHeld: { gt: 0 } },
    _sum: { stockHeld: true },
  });
  return new Map(rows.map(r => [r.productServiceId, r._sum.stockHeld ?? 0]));
}

/**
 * Record a count.
 *
 * `count` is everything unsold, including units someone is paying for this
 * minute, because that is what a person counting a shelf or another system
 * reports. Those units are subtracted here. If the count was taken a while ago,
 * `countedAt` also subtracts what has sold since, so an old number cannot
 * bring sold units back to life.
 */
export async function setCount(opts: {
  merchantId: string; productServiceId: string; count: number; reason: CountReason; note?: string; countedAt?: Date;
}): Promise<number> {
  const count = parseCount(opts.count);
  if (opts.countedAt) {
    const age = Date.now() - opts.countedAt.getTime();
    if (Number.isNaN(age) || age < -5 * 60_000) throw refuse('countedAt must be a past date and time.', 400);
    if (age > MAX_COUNT_AGE_MS) throw refuse('That count is more than 7 days old. Please send a fresh one.', 400);
  }
  return prisma.$transaction(async (tx) => {
    // Lock the row so a sale cannot slip between reading and writing.
    const [row] = await tx.$queryRaw<{ stockQuantity: number; type: string; trackStock: boolean }[]>`
      SELECT "stockQuantity", "type", "trackStock" FROM "ProductService"
      WHERE "id" = ${opts.productServiceId} AND "merchantId" = ${opts.merchantId} FOR UPDATE`;
    if (!row) throw refuse('Item not found.', 404);
    if (row.type !== 'PRODUCT') throw refuse('Services use your schedule instead of a stock count.', 400);
    const held = (await heldNow(tx, [opts.productServiceId])).get(opts.productServiceId) ?? 0;
    let soldSince = 0;
    if (opts.countedAt) {
      const agg = await tx.transaction.aggregate({
        where: {
          productServiceId: opts.productServiceId,
          completedAt: { gt: opts.countedAt },
          // A refunded item that has not been put back is still gone.
          OR: [{ status: 'COMPLETED' }, { status: 'REFUNDED', stockHeld: { gt: 0 } }],
        },
        _sum: { quantity: true },
      });
      soldSince = agg._sum.quantity ?? 0;
    }
    const available = Math.max(0, count - held - soldSince);
    await tx.productService.update({
      where: { id: opts.productServiceId },
      data: { stockQuantity: available, trackStock: true },
    });
    if (available !== row.stockQuantity || !row.trackStock) {
      await tx.stockMovement.create({
        data: {
          productServiceId: opts.productServiceId, merchantId: opts.merchantId,
          change: available - row.stockQuantity, balanceAfter: available,
          reason: opts.reason, note: opts.note?.slice(0, 200),
        },
      });
    }
    return available;
  });
}

/** A refunded item came back in sellable condition. The merchant decides; nothing does this automatically. */
export async function returnToStock(merchantId: string, transactionId: string): Promise<number> {
  return prisma.$transaction(async (tx) => {
    const sale = await tx.transaction.findFirst({ where: { id: transactionId, merchantId, status: 'REFUNDED' }, select: { id: true } });
    if (!sale) throw refuse('That refund was not found.', 404);
    const n = await returnUnits(tx, transactionId, 'RETURNED', 'REFUNDED');
    if (n === 0) throw refuse('Those items are already back in stock.', 409);
    return n;
  });
}

export async function listInventory(merchantId: string) {
  const products = await prisma.productService.findMany({
    where: { merchantId, type: 'PRODUCT', isActive: true },
    select: { id: true, name: true, sku: true, trackStock: true, stockQuantity: true, lowStockAt: true },
    orderBy: { name: 'asc' },
  });
  const held = await heldNow(prisma, products.map(p => p.id));
  const refunds = await prisma.transaction.findMany({
    where: { merchantId, status: 'REFUNDED', stockHeld: { gt: 0 } },
    select: { id: true, stockHeld: true, createdAt: true, productService: { select: { name: true } } },
    orderBy: { createdAt: 'desc' },
    take: 50,
  });
  return {
    items: products.map(p => ({
      id: p.id, name: p.name, sku: p.sku, trackStock: p.trackStock,
      available: p.stockQuantity, beingPaidFor: held.get(p.id) ?? 0, lowStockAt: p.lowStockAt,
    })),
    refundsToReturn: refunds.map(r => ({ transactionId: r.id, name: r.productService.name, quantity: r.stockHeld, soldAt: r.createdAt })),
  };
}

// ── Matching rows from a file or another system ──────────────────────────────

export interface CountRow { sku?: string | null; name?: string | null; quantity: unknown }
export interface MatchResult {
  matched: { productServiceId: string; name: string; sku: string | null; from: number | null; to: number }[];
  problems: { row: number; label: string; problem: string }[];
}

const norm = (s: unknown) => String(s ?? '').trim().toLowerCase();

/** Match by item code first, then by exact name. Anything doubtful is reported, never guessed. */
export async function matchRows(merchantId: string, rows: CountRow[]): Promise<MatchResult> {
  const products = await prisma.productService.findMany({
    where: { merchantId, type: 'PRODUCT', isActive: true },
    select: { id: true, name: true, sku: true, trackStock: true, stockQuantity: true },
  });
  const bySku = new Map(products.filter(p => p.sku).map(p => [norm(p.sku), p]));
  const byName = new Map<string, typeof products>();
  for (const p of products) byName.set(norm(p.name), [...(byName.get(norm(p.name)) ?? []), p]);

  const out: MatchResult = { matched: [], problems: [] };
  const seen = new Set<string>();
  rows.forEach((r, i) => {
    const label = String(r.sku || r.name || '(blank)').slice(0, 100);
    const fail = (problem: string) => out.problems.push({ row: i + 1, label, problem });
    const q = r.quantity;
    if (typeof q !== 'number' || !Number.isInteger(q) || q < 0 || q > MAX_STOCK) return fail('The quantity is not a whole number, zero or more.');
    let p = r.sku ? bySku.get(norm(r.sku)) : undefined;
    if (!p && r.name) {
      const named = byName.get(norm(r.name)) ?? [];
      if (named.length > 1) return fail('You have more than one item with this name. Give them item codes first.');
      p = named[0];
    }
    if (!p) return fail('No item of yours matches this code or name.');
    if (seen.has(p.id)) return fail('This item appears more than once. Only the first row is used.');
    seen.add(p.id);
    out.matched.push({ productServiceId: p.id, name: p.name, sku: p.sku, from: p.trackStock ? p.stockQuantity : null, to: q });
  });
  return out;
}

// ── Connection keys ──────────────────────────────────────────────────────────

const KEY_PREFIX = 'gcstock_';
const MAX_KEYS = 5;
const hashKey = (key: string) => crypto.createHash('sha256').update(key).digest('hex');

/** The full key is returned once, here, and cannot be read again. */
export async function createKey(merchantId: string, label: string) {
  const live = await prisma.inventoryKey.count({ where: { merchantId, revokedAt: null } });
  if (live >= MAX_KEYS) throw refuse(`You can have up to ${MAX_KEYS} connections. Remove one you no longer use first.`, 409);
  const key = KEY_PREFIX + crypto.randomBytes(32).toString('base64url');
  const row = await prisma.inventoryKey.create({
    data: { merchantId, label: label.trim().slice(0, 60) || 'My system', keyHash: hashKey(key), keyHint: key.slice(-4) },
  });
  return { id: row.id, label: row.label, key };
}

export const listKeys = (merchantId: string) =>
  prisma.inventoryKey.findMany({
    where: { merchantId, revokedAt: null },
    select: { id: true, label: true, keyHint: true, lastUsedAt: true, createdAt: true },
    orderBy: { createdAt: 'desc' },
  });

export async function revokeKey(merchantId: string, id: string) {
  const r = await prisma.inventoryKey.updateMany({ where: { id, merchantId, revokedAt: null }, data: { revokedAt: new Date() } });
  if (r.count === 0) throw refuse('That connection was not found.', 404);
}

/** The merchant a key belongs to, or null. A suspended account's keys stop working. */
export async function merchantForKey(key: string): Promise<string | null> {
  if (!key.startsWith(KEY_PREFIX) || key.length > 200) return null;
  const row = await prisma.inventoryKey.findUnique({
    where: { keyHash: hashKey(key) },
    select: { id: true, revokedAt: true, merchantId: true, merchant: { select: { user: { select: { isActive: true } } } } },
  });
  if (!row || row.revokedAt || !row.merchant.user.isActive) return null;
  prisma.inventoryKey.update({ where: { id: row.id }, data: { lastUsedAt: new Date() } }).catch(() => {});
  return row.merchantId;
}
