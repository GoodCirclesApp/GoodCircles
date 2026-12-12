import { Response } from 'express';
import { prisma } from '../lib/prisma';
import { AuthRequest } from '../middleware/authMiddleware';
import { logger } from '../utils/logger';
import { TIER_CONFIG } from '../../../types/catalog';

/**
 * Catalog import COGS metrics, computed from real rows.
 *
 * CatalogMonitorDashboard has always fetched /api/admin/catalog/metrics; the
 * endpoint did not exist, so the dashboard could only ever show its loading
 * state. The monitoring module beside it (services/catalogMonitor.ts) keeps its
 * counters in a module-level array, which would hold nothing across requests.
 *
 * This reads CatalogImport and CatalogBilling instead, so every number on the
 * dashboard traces to a row. Tier budgets come from TIER_CONFIG rather than a
 * second copy -- the same reasoning that moved the split rates into splitRates.ts
 * after they drifted apart in four places.
 *
 * Money note: CatalogBilling.amountCharged and actualCogs are INTEGER CENTS, and
 * the dashboard displays dollars. The conversion happens here, once.
 */

const OVERSPEND_ALERT_THRESHOLD = 1.2; // flag an import that exceeds its tier budget by >20%

function centsToDollars(cents: number | null | undefined): number {
  return Math.round(((cents ?? 0) / 100) * 100) / 100;
}

/** Statuses that mean the import finished the job it was paid for. */
const SUCCESS_STATUSES = ['COMPLETED'] as const;
/** Statuses that mean it is still working. */
const ACTIVE_STATUSES = ['QUEUED', 'FETCHING', 'TRANSFORMING', 'REVIEW_READY', 'PUBLISHING'] as const;

export const getCatalogMetrics = async (req: AuthRequest, res: Response) => {
  try {
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const startOfWeek = new Date(startOfToday);
    startOfWeek.setDate(startOfWeek.getDate() - 7);
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);

    const imports = await prisma.catalogImport.findMany({
      select: {
        id: true,
        merchantId: true,
        tier: true,
        status: true,
        actualPlatformCogs: true,
        createdAt: true,
        startedAt: true,
        completedAt: true,
        billing: {
          select: { amountCharged: true, actualCogs: true, status: true, paidAt: true },
        },
      },
    });

    const since = (d: Date) => imports.filter((i) => i.createdAt >= d);
    const succeeded = (rows: typeof imports) =>
      rows.filter((i) => (SUCCESS_STATUSES as readonly string[]).includes(i.status));

    const thisWeek = since(startOfWeek);
    const thisMonth = since(startOfMonth);

    const rate = (rows: typeof imports) =>
      rows.length === 0 ? 0 : Math.round((succeeded(rows).length / rows.length) * 1000) / 10;

    // Per-tier average COGS and margin, from the fee that tier actually charges.
    const avgCogsPerTier: Record<string, { avgCogs: number; avgMargin: number; count: number }> = {};
    for (const cfg of TIER_CONFIG) {
      const rows = imports.filter((i) => i.tier === cfg.tier && i.actualPlatformCogs != null);
      const count = rows.length;
      const avgCogs =
        count === 0
          ? 0
          : Math.round((rows.reduce((s, i) => s + (i.actualPlatformCogs ?? 0), 0) / count) * 100) / 100;
      const avgMargin = cfg.fee > 0 ? Math.round(((cfg.fee - avgCogs) / cfg.fee) * 1000) / 10 : 0;
      avgCogsPerTier[String(cfg.tier)] = { avgCogs, avgMargin, count };
    }

    // Revenue counts money actually collected, not money invoiced.
    const paidThisMonth = thisMonth.filter((i) => i.billing?.status === 'PAID' || i.billing?.paidAt);
    const totalRevenueThisMonth = centsToDollars(
      paidThisMonth.reduce((s, i) => s + (i.billing?.amountCharged ?? 0), 0)
    );
    const totalCogsThisMonth =
      Math.round(thisMonth.reduce((s, i) => s + (i.actualPlatformCogs ?? 0), 0) * 100) / 100;
    const overallMarginThisMonth =
      totalRevenueThisMonth > 0
        ? Math.round(((totalRevenueThisMonth - totalCogsThisMonth) / totalRevenueThisMonth) * 1000) / 10
        : 0;

    const timed = imports.filter((i) => i.startedAt && i.completedAt);
    const avgProcessingTimeMinutes =
      timed.length === 0
        ? 0
        : Math.round(
            (timed.reduce(
              (s, i) => s + (i.completedAt!.getTime() - i.startedAt!.getTime()) / 60000,
              0
            ) /
              timed.length) *
              10
          ) / 10;

    const budgetFor = (tier: string) =>
      TIER_CONFIG.find((t) => String(t.tier) === String(tier))?.estimatedPlatformCogs ?? 0;

    const cogsAlerts = imports
      .filter((i) => {
        const budget = budgetFor(String(i.tier));
        return budget > 0 && (i.actualPlatformCogs ?? 0) > budget * OVERSPEND_ALERT_THRESHOLD;
      })
      .map((i) => {
        const budgetUsd = budgetFor(String(i.tier));
        const actualUsd = i.actualPlatformCogs ?? 0;
        return {
          importId: i.id,
          merchantId: i.merchantId,
          tier: String(i.tier),
          budgetUsd,
          actualUsd,
          overspendPercent:
            budgetUsd > 0 ? Math.round(((actualUsd - budgetUsd) / budgetUsd) * 1000) / 10 : 0,
          timestamp: i.createdAt.toISOString(),
          // Derived, not stored. Dismissing an alert needs a persisted flag on
          // CatalogImport, which is a migration and is not in place, so the
          // dashboard's resolve control stays disabled rather than pretending.
          resolved: false,
        };
      })
      .sort((a, b) => b.overspendPercent - a.overspendPercent);

    res.json({
      totalImports: imports.length,
      importsToday: since(startOfToday).length,
      importsThisWeek: thisWeek.length,
      importsThisMonth: thisMonth.length,
      overallSuccessRate: rate(imports),
      successRateThisWeek: rate(thisWeek),
      avgCogsPerTier,
      totalRevenueThisMonth,
      totalCogsThisMonth,
      overallMarginThisMonth,
      avgProcessingTimeMinutes,
      activeJobsNow: imports.filter((i) =>
        (ACTIVE_STATUSES as readonly string[]).includes(i.status)
      ).length,
      cogsAlerts,
    });
  } catch (err: any) {
    logger.error('getCatalogMetrics failed', { error: err.message });
    res.status(500).json({ error: err.message });
  }
};
