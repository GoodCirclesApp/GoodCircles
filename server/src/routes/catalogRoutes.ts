import { Router, Request, Response, NextFunction } from 'express';
import { PrismaClient } from '@prisma/client';
import { authenticateToken, AuthRequest } from '../middleware/authMiddleware';
import { requireConfirmedEmail } from '../middleware/emailConfirmedMiddleware';
import { getStripe } from '../services/stripeService';
import { GC_DISCOUNT_RATE, NONPROFIT_RATE, PLATFORM_RATE, MERCHANT_PROFIT_RATE } from '../lib/splitRates';

const router = Router();
const prisma = new PrismaClient();

// ── Auth guard — resolves JWT → Merchant record ───────────────────────────────
const requireMerchant = [
  authenticateToken,
  async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const merchant = await prisma.merchant.findUnique({ where: { userId: req.user!.id } });
      if (!merchant) return res.status(403).json({ error: 'Merchant profile not found' });
      (req as any).merchant = merchant;
      next();
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  },
];

/**
 * Confirms the import belongs to the merchant asking about it.
 *
 * requireMerchant above proves WHO is calling. It says nothing about whether
 * the import in the URL is theirs -- and every per-import route below looked it
 * up by id alone. Import ids are cuids and not guessable, but that is not an
 * authorization model: any merchant holding another's id could read their
 * import status, read every imported product with its original titles,
 * descriptions and costs, edit those products, run bulk actions over them, and
 * publish another merchant's catalog into their own store.
 *
 * Returns the import, or answers 404 and returns null. 404 rather than 403, so
 * the reply cannot be used to confirm that somebody else's import exists.
 */
async function importForCaller(req: AuthRequest, res: Response, importId: string) {
  const merchant = (req as any).merchant as { id: string };
  const record = await prisma.catalogImport.findFirst({
    where: { id: importId, merchantId: merchant.id },
  });
  if (!record) {
    res.status(404).json({ error: 'Import not found' });
    return null;
  }
  return record;
}

// ── GoodCircles Revenue Split pricing breakdown ───────────────────────────────
// Flow: MSRP × 0.90 = consumer price; net profit = consumer price − COGS
// Nonprofit = 10% of net profit; Platform = 1% of net profit; Merchant = COGS + 89%
function buildGCPricingBreakdown(msrp: number, cogs: number) {
  const gcDiscount = msrp * GC_DISCOUNT_RATE;
  const consumerPrice = msrp - gcDiscount;
  const netProfit = consumerPrice - cogs;
  const nonprofitContribution = netProfit * NONPROFIT_RATE;
  const platformFee = netProfit * PLATFORM_RATE;
  const merchantProfit = netProfit * MERCHANT_PROFIT_RATE;
  const merchantMarginPercent = consumerPrice > 0
    ? (merchantProfit / consumerPrice) * 100
    : 0;

  return {
    merchantCogs: r2(cogs),
    suggestedRetailPrice: r2(consumerPrice),
    gcDiscount: r2(gcDiscount),
    nonprofitContribution: r2(nonprofitContribution),
    platformFee: r2(platformFee),
    merchantNetProfit: r2(merchantProfit),
    merchantMarginPercent: r1(merchantMarginPercent),
  };
}

function r2(n: number) { return Math.round(n * 100) / 100; }
function r1(n: number) { return Math.round(n * 10) / 10; }

const MEMBER_DISCOUNT = 0.10;



// ── Routes ────────────────────────────────────────────────────────────────────

/**
 * GET /api/catalog/connect/:platform
 * Returns the OAuth redirect URL for the platform.
 */
router.get('/connect/:platform', ...requireMerchant, async (req: AuthRequest, res: Response) => {
  try {
    const platform = (req.params.platform as string).toUpperCase();
    res.json({ authUrl: `https://oauth.${platform.toLowerCase()}.com/authorize` });
  } catch (err: any) {
    res.status(500).json({ error: 'Failed to connect' });
  }
});

/**
 * POST /api/catalog/scan
 */
router.post('/scan', ...requireMerchant, async (req: AuthRequest, res: Response) => {
  try {
    const { platform } = req.body;
    res.json({ productCount: 0 });
  } catch (err: any) {
    res.status(500).json({ error: 'Scan failed' });
  }
});

/**
 * POST /api/catalog/checkout
 * Creates CatalogImport + CatalogBilling records and returns the import ID.
 */
router.post('/checkout', ...requireMerchant, requireConfirmedEmail, async (req: AuthRequest, res: Response) => {
  try {
    const { tier, platform, productCount } = req.body;
    const merchant = (req as any).merchant;

    const tierFees: Record<string, number> = {
      STARTER: 7500, GROWTH: 15000, PROFESSIONAL: 30000, ENTERPRISE: 50000,
    };
    const fee = tierFees[tier] ?? 7500;


    // Live mode: persist to DB
    const catalogImport = await prisma.catalogImport.create({
      data: {
        merchantId: merchant.id,
        sourcePlatform: platform,
        tier,
        productCount: productCount || 0,
        status: 'QUEUED',
      },
    });

    await prisma.catalogBilling.create({
      data: {
        importId: catalogImport.id,
        merchantId: merchant.id,
        tier,
        productCount: productCount || 0,
        amountCharged: fee,
        idempotencyKey: `gc_catalog_${merchant.id}_${catalogImport.id}`,
        status: 'PENDING',
      },
    });

    res.json({ importId: catalogImport.id, jobId: catalogImport.id, fee: fee / 100 });
  } catch (err: any) {
    console.error('[Catalog] Checkout error:', err);
    res.status(500).json({ error: 'Checkout failed' });
  }
});

/**
 * GET /api/catalog/import/:importId/status
 */
router.get('/import/:importId/status', ...requireMerchant, async (req: AuthRequest, res: Response) => {
  try {
    const importId = String(req.params.importId);

    const record = await importForCaller(req, res, importId);
    if (!record) return;

    const productCount = await prisma.catalogProduct.count({ where: { importId } });
    const transformedCount = await prisma.catalogProduct.count({ where: { importId, status: { not: 'PENDING' } } });

    const statusMap: Record<string, number> = { QUEUED: 5, FETCHING: 30, TRANSFORMING: 70, REVIEW_READY: 100, PUBLISHING: 95, COMPLETED: 100, FAILED: 0 };
    const progress = statusMap[record.status] ?? 0;

    res.json({ status: record.status, progress, fetchedProducts: productCount, transformedProducts: transformedCount, totalProducts: record.productCount, currentPhase: record.status, estimatedTimeRemaining: null, error: record.status === 'FAILED' ? 'Import failed' : null });
  } catch (err: any) {
    res.status(500).json({ error: 'Status check failed' });
  }
});

/**
 * GET /api/catalog/import/:importId/products
 */
router.get('/import/:importId/products', ...requireMerchant, async (req: AuthRequest, res: Response) => {
  try {
    const importId = String(req.params.importId);
    if (!(await importForCaller(req, res, importId))) return;

    const dbProducts = await prisma.catalogProduct.findMany({
      where: { importId },
      orderBy: { createdAt: 'asc' },
    });

    const products = dbProducts.map((p) => ({
      id: p.id,
      sourceId: p.sourceId,
      originalTitle: p.originalTitle,
      originalDescription: p.originalDescription,
      originalPrice: p.originalPrice,
      originalImages: [],
      originalCategory: p.originalCategory,
      aiTitle: p.merchantTitle || p.originalTitle,
      aiDescription: p.merchantDescription || p.originalDescription || '',
      suggestedCogs: p.merchantCogs ?? (p.originalPrice * 0.5),
      suggestedPrice: p.merchantPrice ?? p.originalPrice,
      gcCategory: p.merchantCategory || p.aiCategory || 'General',
      flags: [],
      pricingBreakdown: buildGCPricingBreakdown(
        p.merchantPrice ?? p.originalPrice,
        p.merchantCogs ?? p.originalPrice * 0.5,
      ),
      status: p.status,
      cogsVerified: p.cogsVerified,
    }));

    res.json({ products });
  } catch (err: any) {
    res.status(500).json({ error: 'Products fetch failed' });
  }
});

/**
 * PUT /api/catalog/import/:importId/products/:productId
 * Update status, merchant edits, and COGS verification.
 */
router.put('/import/:importId/products/:productId', ...requireMerchant, async (req: AuthRequest, res: Response) => {
  try {
    const importId = String(req.params.importId);
    if (!(await importForCaller(req, res, importId))) return;
    const productId = String(req.params.productId);
    const updates = req.body;


    const updateData: any = {};
    if (updates.status) updateData.status = updates.status;
    if (updates.editedTitle !== undefined) updateData.merchantTitle = updates.editedTitle;
    if (updates.editedDescription !== undefined) updateData.merchantDescription = updates.editedDescription;
    if (updates.editedPrice !== undefined) updateData.merchantPrice = updates.editedPrice;
    if (updates.editedCategory !== undefined) updateData.merchantCategory = updates.editedCategory;
    if (updates.editedCogs !== undefined) updateData.merchantCogs = updates.editedCogs;
    if (updates.cogsVerified !== undefined) updateData.cogsVerified = updates.cogsVerified;

    await prisma.catalogProduct.update({ where: { id: productId }, data: updateData });
    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ error: 'Product update failed' });
  }
});

/**
 * POST /api/catalog/import/:importId/bulk-action
 */
router.post('/import/:importId/bulk-action', ...requireMerchant, async (req: AuthRequest, res: Response) => {
  try {
    const importId = String(req.params.importId);
    if (!(await importForCaller(req, res, importId))) return;
    const { action, productIds } = req.body;


    const newStatus = action === 'accept' ? 'ACCEPTED' : 'REJECTED';
    await prisma.catalogProduct.updateMany({
      where: { importId, id: { in: productIds || [] } },
      data: { status: newStatus },
    });

    res.json({ success: true, action, updated: productIds?.length || 0 });
  } catch (err: any) {
    res.status(500).json({ error: 'Bulk action failed' });
  }
});

/**
 * POST /api/catalog/import/:importId/publish
 * Enforces COGS verification + margin validation before writing to ProductService.
 */
router.post('/import/:importId/publish', ...requireMerchant, requireConfirmedEmail, async (req: AuthRequest, res: Response) => {
  try {
    const importId = String(req.params.importId);
    const merchant = (req as any).merchant;
    // Without this, a merchant could publish ANOTHER merchant's imported
    // catalog into their own store.
    if (!(await importForCaller(req, res, importId))) return;

    // Fetch all accepted products
    const accepted = await prisma.catalogProduct.findMany({
      where: { importId, status: 'ACCEPTED' },
    });

    if (accepted.length === 0) {
      return res.status(400).json({ error: 'No accepted products to publish' });
    }

    // Gate 1: all accepted products must have COGS verified
    const unverified = accepted.filter((p) => !p.cogsVerified);
    if (unverified.length > 0) {
      return res.status(400).json({
        error: `${unverified.length} product(s) have unverified COGS. Please verify all costs before publishing.`,
        unverifiedIds: unverified.map((p) => p.id),
      });
    }

    // Gate 2: margin validation — price × 0.9 must exceed COGS
    const invalidMargin: string[] = [];
    for (const p of accepted) {
      const finalPrice = p.merchantPrice ?? p.originalPrice;
      const finalCogs = p.merchantCogs ?? p.originalPrice * 0.5;
      if (finalPrice * (1 - MEMBER_DISCOUNT) <= finalCogs) {
        invalidMargin.push(p.id);
      }
    }
    if (invalidMargin.length > 0) {
      return res.status(400).json({
        error: `${invalidMargin.length} product(s) have insufficient margin. Price × 0.9 must exceed COGS.`,
        invalidIds: invalidMargin,
      });
    }

    // Publish: create ProductService records
    const published: string[] = [];
    for (const p of accepted) {
      const finalPrice = p.merchantPrice ?? p.originalPrice;
      const finalCogs = p.merchantCogs ?? p.originalPrice * 0.5;
      const finalTitle = p.merchantTitle || p.originalTitle;
      const finalDescription = p.merchantDescription || p.originalDescription || '';
      const finalCategory = p.merchantCategory || p.aiCategory || 'General';

      const product = await prisma.productService.create({
        data: {
          merchantId: merchant.id,
          name: finalTitle,
          description: finalDescription,
          price: finalPrice,
          cogs: finalCogs,
          category: finalCategory,
          type: 'PRODUCT',
          isActive: true,
          isClearance: false,
        },
      });

      await prisma.catalogProduct.update({
        where: { id: p.id },
        data: { status: 'PUBLISHED', publishedProductId: product.id, finalPrice, finalCogs, finalTitle, finalDescription, finalCategory },
      });

      published.push(product.id);
    }

    await prisma.catalogImport.update({ where: { id: importId }, data: { status: 'COMPLETED', completedAt: new Date() } });

    res.json({ success: true, publishedCount: published.length, importId, message: `Successfully published ${published.length} products to your storefront.` });
  } catch (err: any) {
    console.error('[Catalog] Publish error:', err);
    res.status(500).json({ error: 'Publish failed' });
  }
});

/**
 * GET /api/catalog/imports
 */
router.get('/imports', ...requireMerchant, async (req: AuthRequest, res: Response) => {
  try {
    const merchant = (req as any).merchant;
    const imports = await prisma.catalogImport.findMany({
      where: { merchantId: merchant.id },
      orderBy: { createdAt: 'desc' },
    });
    res.json(imports);
  } catch (err: any) {
    res.status(500).json({ error: 'Imports list failed' });
  }
});

/**
 * GET /api/catalog/billing/history
 */
router.get('/billing/history', ...requireMerchant, async (req: AuthRequest, res: Response) => {
  try {
    const merchant = (req as any).merchant;
    const billing = await prisma.catalogBilling.findMany({
      where: { merchantId: merchant.id },
      orderBy: { createdAt: 'desc' },
    });
    res.json(billing);
  } catch (err: any) {
    res.status(500).json({ error: 'Billing history failed' });
  }
});

/**
 * POST /api/catalog/webhook/stripe
 * Stripe webhook for payment confirmation (raw body required — registered in server.ts)
 */
router.post('/webhook/stripe', async (req: Request, res: Response) => {
  // Verify the Stripe signature against the raw body (raw parser registered in server.ts).
  // Mirrors the primary webhook in paymentController.ts. Reuses STRIPE_WEBHOOK_SECRET —
  // the catalog flow uses the same Stripe account today.
  // TODO(go-live): if catalog billing gets its OWN Stripe webhook endpoint, give it a
  // dedicated signing secret (e.g. CATALOG_STRIPE_WEBHOOK_SECRET) — otherwise
  // constructEvent will reject events signed by that separate endpoint.
  const sig = req.headers['stripe-signature'];
  const endpointSecret = process.env.STRIPE_WEBHOOK_SECRET;

  // Fail CLOSED when the secret is absent: do NOT process unverified payloads.
  // 503 (not 400) so Stripe retries once the secret is configured in the environment.
  if (!endpointSecret) {
    console.error('[Catalog] STRIPE_WEBHOOK_SECRET not set — rejecting webhook (cannot verify signature).');
    return res.status(503).json({ error: 'Webhook signature verification not configured.' });
  }

  let event: any;
  try {
    const stripe = getStripe();
    event = stripe.webhooks.constructEvent(req.body, sig as string, endpointSecret);
  } catch (err: any) {
    console.error('[Catalog] Stripe webhook signature verification failed:', err.message);
    return res.status(400).send(`Webhook Error: ${err.message}`);
  }

  // Idempotency: skip an already-processed event id (Stripe redelivers on retry).
  const alreadyProcessed = await prisma.processedWebhookEvent.findUnique({
    where: { eventId_source: { eventId: event.id, source: 'catalog' } },
  });
  if (alreadyProcessed) {
    console.log(`[Catalog] Webhook event ${event.id} already processed — skipping.`);
    return res.json({ received: true });
  }

  try {
    if (event.type === 'checkout.session.completed') {
      const session = event.data.object;
      const importId = session.metadata?.importId;
      if (importId) {
        await prisma.catalogBilling.updateMany({
          where: { importId },
          data: { status: 'PAID', stripeCheckoutSessionId: session.id, paidAt: new Date() },
        });
        await prisma.catalogImport.updateMany({
          where: { id: importId },
          data: { status: 'FETCHING', startedAt: new Date() },
        });
      }
    }

    // Mark processed LAST so a thrown error above leaves it unmarked and Stripe retries.
    await prisma.processedWebhookEvent.create({
      data: { eventId: event.id, eventType: event.type, source: 'catalog' },
    }).catch((e) => console.error('[Catalog] failed to record processed webhook event:', e));

    res.json({ received: true });
  } catch (err: any) {
    console.error('[Catalog] Stripe webhook error:', err);
    res.status(400).json({ error: err.message });
  }
});

export default router;
