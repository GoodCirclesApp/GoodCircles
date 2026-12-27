// Sentry first: it instruments modules as they load, so anything imported
// before it is only partially covered. Does nothing unless SENTRY_DSN is set.
import { initSentry, captureServerError } from './server/src/lib/sentry';
initSentry();

import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';

import authRoutes from './server/src/routes/authRoutes';
import emailRoutes from './server/src/routes/emailRoutes';
import neighborRoutes from './server/src/routes/neighborRoutes';
import merchantRoutes from './server/src/routes/merchantRoutes';
import marketplaceRoutes from './server/src/routes/marketplaceRoutes';
import nonprofitRoutes from './server/src/routes/nonprofitRoutes';
import paymentRoutes from './server/src/routes/paymentRoutes';
import checkoutRoutes from './server/src/routes/checkoutRoutes';
import nettingRoutes from './server/src/routes/nettingRoutes';
import creditRoutes from './server/src/routes/creditRoutes';
import adminRoutes from './server/src/routes/adminRoutes';
import bookingRoutes from './server/src/routes/bookingRoutes';
import dataCoopRoutes from './server/src/routes/dataCoopRoutes';
import coopRoutes from './server/src/routes/coopRoutes';
import cdfiRoutes from './server/src/routes/cdfiRoutes';
import impactRoutes from './server/src/routes/impactRoutes';
import leaderboardRoutes from './server/src/routes/leaderboardRoutes';
import feedRoutes from './server/src/routes/feedRoutes';
import communityFundRoutes from './server/src/routes/communityFundRoutes';
import benefitRoutes from './server/src/routes/benefitRoutes';
import supplyChainRoutes from './server/src/routes/supplyChainRoutes';
import adminImpactRoutes from './server/src/routes/adminImpactRoutes';
import municipalRoutes from './server/src/routes/municipalRoutes';
import betaRoutes from './server/src/routes/betaRoutes';
import catalogRoutes from './server/src/routes/catalogRoutes';
import affiliateRoutes from './server/src/routes/affiliateRoutes';
import governanceRoutes from './server/src/routes/governanceRoutes';
import imageRoutes from './server/src/routes/imageRoutes';
import { describeImageStorageConfig } from './server/src/services/imageStorageService';
import refundRoutes from './server/src/routes/refundRoutes';
import dmsRoutes from './server/src/routes/dmsRoutes';
import searchRoutes from './server/src/routes/searchRoutes';
import complianceRoutes from './server/src/routes/complianceRoutes';
import testRoutes from './server/src/routes/testRoutes';
import waitlistRoutes from './server/src/routes/waitlistRoutes';
import electionRoutes from './server/src/routes/electionRoutes';
import { runElectionWeeklyDigest } from './server/src/controllers/electionController';
import { ensureMeridianSeeds } from './server/src/services/seedImportService';
import { runDataRetention } from './server/src/services/dataRetentionService';
import { backfillTaxIdEncryption } from './server/src/services/encryptionBackfillService';
import { fireCriticalAlert, CriticalKind } from './server/src/services/criticalAlertService';
import inboundEmailRoutes from './server/src/routes/inboundEmailRoutes';

import { ReferralService } from './server/src/services/referralService';
import { GovernanceService } from './server/src/services/governanceService';
import { BookingService } from './server/src/services/bookingService';
import { DataCoopService } from './server/src/services/dataCoopService';
import { NettingService } from './server/src/services/nettingService';
import { CoopService } from './server/src/services/coopService';
import { RegionalMetricsService } from './server/src/services/regionalMetricsService';
import { IrsVerificationService } from './server/src/services/irsVerificationService';
import { StateStandingService } from './server/src/services/stateStandingService';
import { FfiecGeocodingService } from './server/src/services/ffiecGeocodingService';
import { FeatureFlagService } from './server/src/services/featureFlagService';
import { sendNonprofitDailyDigest } from './server/src/services/emailService';
import { prisma } from './server/src/lib/prisma';
import { checkInboundSilence, auditAlertRecipient } from './server/src/services/pipelineHealthService';
import accountRoutes from './server/src/routes/accountRoutes';
import { config, validateConfig } from './server/src/config';
import { auditEnvAtBoot } from './server/src/utils/envAudit';
import { logger } from './server/src/utils/logger';
import { requestId } from './server/src/middleware/requestId';
import { ErrorLogService } from './server/src/services/errorLogService';
import { LocalDollarGraphService } from './server/src/services/localDollarGraphService';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function startServer() {
  // Ensure all schema columns exist before handling any requests
  await ensureColumns();

  // Log any environment-config issues (non-fatal) so they surface in the deploy log.
  validateConfig();
  // Catches the silent case validateConfig cannot: a required variable that is
  // set under a different capitalization (e.g. Stripe_Webhook_Secret vs
  // STRIPE_WEBHOOK_SECRET). Non-fatal; logs at error level in production only.
  auditEnvAtBoot();
  // One-off diagnostic for the image bucket binding: reports which IMAGES_S3_*
  // variables arrived, and whether an unresolved reference is the reason. Names and
  // status only, never values.
  try {
    const imageCfg = describeImageStorageConfig();
    // Flattened into the message: structured metadata is not rendered by the log
    // viewer, so a second argument here is invisible where it is actually read.
    const summary = Object.entries(imageCfg)
      .map(([k, v]) => `${k}=${v}`)
      .join(' | ');
    logger.info(`[imageStorage] ${summary}`);
  } catch (e) {
    logger.warn('[imageStorage] could not describe config');
  }

  const app = express();
  const PORT = config.port;
  const isProd = config.isProd;

  // ── Request correlation id (first, so every log line + error can be traced) ──
  app.use(requestId);

  // ── Security headers ───────────────────────────────────────────
  // CSP baseline (compliance audit D10). This origin also serves the compiled SPA
  // in production, so script/style/connect stay intentionally permissive
  // ('unsafe-inline'/'unsafe-eval'/https:) to avoid breaking the app or Stripe
  // Elements. The high-value, zero-breakage lock-downs — frame-ancestors 'none'
  // (anti-clickjacking, stricter than the default X-Frame-Options), object-src
  // 'none', and base-uri 'self' — are enforced. Tighten script-src to nonces in a
  // later hardening pass once the SPA's inline-script inventory is pinned.
  app.use(helmet({
    contentSecurityPolicy: {
      useDefaults: true,
      directives: {
        'script-src': ["'self'", "'unsafe-inline'", "'unsafe-eval'", 'https:'],
        'style-src': ["'self'", "'unsafe-inline'", 'https:'],
        'img-src': ["'self'", 'data:', 'https:'],
        'font-src': ["'self'", 'data:', 'https:'],
        'connect-src': ["'self'", 'https:'],
        'frame-src': ["'self'", 'https://js.stripe.com', 'https://hooks.stripe.com'],
        'frame-ancestors': ["'none'"],
        'base-uri': ["'self'"],
        'object-src': ["'none'"],
      },
    },
    crossOriginEmbedderPolicy: false,
  }));

  // ── CORS ───────────────────────────────────────────────────────
  const allowedOrigins = process.env.ALLOWED_ORIGINS
    ? process.env.ALLOWED_ORIGINS.split(',').map(s => s.trim())
    : ['http://localhost:3000', 'http://localhost:5173', 'http://localhost:3001'];

  // Allow the separately-deployed landing page (Netlify / Vercel etc.)
  if (process.env.LANDING_URL) {
    allowedOrigins.push(process.env.LANDING_URL.trim());
  }

  app.use(cors({
    origin: (origin, callback) => {
      if (!origin) return callback(null, true); // server-to-server
      if (allowedOrigins.includes(origin)) return callback(null, true);
      // Allow any HTTPS origin — sensitive endpoints are protected by JWT Bearer
      // tokens (not cookies), so CSRF via CORS bypass is not a threat vector.
      if (origin.startsWith('https://')) return callback(null, true);
      callback(new Error('Not allowed by CORS'));
    },
    credentials: true,
  }));

  // ── Rate limiting ──────────────────────────────────────────────
  // One page load of the SPA fires roughly 25 API calls — profile, wallet,
  // governance, marketplace, feed and the rest, several of them twice because
  // the store boots before the view decides what to render. At the old ceiling
  // of 200 per 15 minutes that was EIGHT page loads before a member was locked
  // out, which is what happened on 19 December: confirming two accounts, with
  // reloads in between, exhausted the budget and the app started answering 429.
  //
  // Two changes, both of which that incident forced:
  //
  // 1. The ceiling is raised. 1000 per 15 minutes is ~66 a minute, which still
  //    bounds abuse but leaves room for ordinary use of a data-hungry SPA.
  // 2. /api/auth and the health probe are SKIPPED here. Auth has its own,
  //    stricter limiter below; counting it twice meant ordinary app use could
  //    exhaust the shared budget and then refuse the very login needed to
  //    recover — a lockout with no way out except waiting. The readiness probe
  //    is polled by the status badge every 60 seconds from the member's own
  //    browser, so it was spending their quota to tell them the service was up:
  //    148 of 426 requests in one sample.
  const apiLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: isProd ? 1000 : 5000,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many requests. Please try again in a few minutes.' },
    // Mounted at '/api/', so Express strips that prefix and req.path reads
    // '/auth/login'. Both spellings are matched rather than relying on it:
    // if this predicate silently stopped matching, the lockout would come back.
    skip: (req) => /^\/(api\/)?(auth|health)(\/|$)/.test(req.path),
  });
  app.use('/api/', apiLimiter);

  // 20 was tight once refresh, verify-email and password reset all landed here:
  // several tabs refreshing at once could spend it. Raised to 50, which is still
  // restrictive for guessing, because the real brute-force control is now the
  // PER-ACCOUNT lockout in authController — ten failures locks that account for
  // fifteen minutes regardless of how many addresses the attempts come from.
  const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: isProd ? 50 : 200,
    message: { error: 'Too many auth attempts. Please try again later.' },
  });
  app.use('/api/auth/login', authLimiter);
  app.use('/api/auth/register', authLimiter);
  // Refresh mints new tokens from a presented refresh token — brute/abuse surface,
  // so it gets the strict auth limiter too (compliance audit D7).
  app.use('/api/auth/refresh', authLimiter);
  // Recovery is unauthenticated by necessity, so it carries the same strict cap:
  // forgot-password is an email-sending trigger open to the internet, and the two
  // reset routes are a token-guessing surface.
  app.use('/api/auth/forgot-password', authLimiter);
  app.use('/api/auth/reset-password', authLimiter);
  app.use('/api/auth/verify-email', authLimiter);

  // Compliance sync triggers kick off expensive IRS / state-standing downloads
  // (10–30 min jobs). Even though these are now PLATFORM-only (audit D5), cap them
  // so a wedged UI or a compromised admin token can't stampede the upstreams (D7).
  const syncLimiter = rateLimit({
    windowMs: 60 * 60 * 1000,
    max: isProd ? 5 : 100,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Sync already requested recently. Please wait before retrying.' },
  });
  app.use('/api/compliance/irs/sync', syncLimiter);
  app.use('/api/compliance/state-standing/sync', syncLimiter);

  // ── Trust proxy (needed behind reverse proxy / Railway / Render) ─
  if (isProd) app.set('trust proxy', 1);

  // ── Static files (serve EARLY, before other middleware) ──────────
  if (isProd) {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
  }

  // Webhooks need raw body - must be before express.json()
  app.use('/api/payment/webhook', express.raw({ type: 'application/json' }));
  app.use('/api/catalog/webhook/stripe', express.raw({ type: 'application/json' }));
  app.use('/api/inbound/webhook', express.raw({ type: 'application/json' }));
  app.use('/api/email/webhook/resend', express.raw({ type: 'application/json' }));

  app.use(express.json());

  // ══════════════════════════════════════════════════════════════
  // API Routes
  // ══════════════════════════════════════════════════════════════
  app.use('/api/auth', authRoutes);
  app.use('/api/account', accountRoutes);
  app.use('/api/email', emailRoutes);
  app.use('/api/neighbor', neighborRoutes);
  app.use('/api/merchant', merchantRoutes);
  app.use('/api/marketplace', marketplaceRoutes);
  app.use('/api/nonprofit', nonprofitRoutes);
  app.use('/api/payment', paymentRoutes);
  app.use('/api/checkout', checkoutRoutes);
  app.use('/api/netting', nettingRoutes);
  app.use('/api/coop', coopRoutes);
  app.use('/api/credits', creditRoutes);
  app.use('/api/admin/impact', adminImpactRoutes); // must be before /api/admin (which has global auth)
  app.use('/api/admin', adminRoutes);
  app.use('/api/bookings', bookingRoutes);
  app.use('/api/data-coop', dataCoopRoutes);
  app.use('/api/cdfi', cdfiRoutes);
  app.use('/api/impact', impactRoutes);
  app.use('/api/leaderboard', leaderboardRoutes);
  app.use('/api/feed', feedRoutes);
  app.use('/api/community-fund', communityFundRoutes);
  app.use('/api/benefits', benefitRoutes);
  app.use('/api/supply-chain', supplyChainRoutes);
  app.use('/api/municipal', municipalRoutes);
  app.use('/api/beta', betaRoutes);
  app.use('/api/catalog', catalogRoutes);
  app.use('/api/affiliate', affiliateRoutes);
  app.use('/api/governance', governanceRoutes);
  // Product images: public GET, merchant-only POST (raw body handled inside).
  app.use('/api/images', imageRoutes);
  app.use('/api/transactions', refundRoutes);
  app.use('/api/dms', dmsRoutes);
  app.use('/api/search', searchRoutes);
  app.use('/api/compliance', complianceRoutes);
  app.use('/api/admin/test', testRoutes);
  app.use('/api/waitlist', waitlistRoutes);
  app.use('/api/election', electionRoutes);
  app.use('/api/inbound', inboundEmailRoutes);

  app.get('/api/health', (req, res) => {
    res.json({ status: 'ok', message: 'Good Circles API is running', version: '1.0.0-beta' });
  });

  // Readiness probe: liveness (/api/health) only says the process is up; this
  // verifies the DB is actually reachable (SELECT 1) so a free external uptime
  // monitor (e.g. UptimeRobot) can distinguish "process up" from "can't serve".
  // Returns 503 when the DB is unreachable.
  app.get('/api/health/ready', async (req, res) => {
    try {
      await prisma.$queryRaw`SELECT 1`;
      res.json({ status: 'ready', db: 'up' });
    } catch {
      res.status(503).json({ status: 'unavailable', db: 'down' });
    }
  });


  // ══════════════════════════════════════════════════════════════
  // Static files & SPA fallback (MUST come after API routes)
  // ══════════════════════════════════════════════════════════════
  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use((req, res, next) => {
      if (req.method === 'GET' && !req.path.startsWith('/api') && !req.path.includes('.')) {
        res.sendFile(path.join(distPath, 'index.html'));
      } else {
        next();
      }
    });
  }

  // ══════════════════════════════════════════════════════════════
  // Error handler (MUST be last middleware)
  // ══════════════════════════════════════════════════════════════
  app.use((err: any, req: any, res: any, next: any) => {
    // Always log full detail server-side (stack included) for diagnostics, tagged
    // with the request id so a single failing request can be traced end to end.
    logger.error('Unhandled request error', {
      requestId: req.id,
      method: req.method,
      url: req.originalUrl,
      detail: err && err.stack ? err.stack : (err && err.message) || String(err),
    });

    // If the response has already started streaming, we cannot send a body —
    // hand off to Express's default handler to close the connection.
    if (res.headersSent) return next(err);

    const status = Number(err && (err.status || err.statusCode)) || 500;
    const isClientError = status >= 400 && status < 500;

    // Capture real (5xx) failures to the in-house error monitor (Admin Portal →
    // Error Monitor). Best-effort + fire-and-forget — never blocks the response.
    if (status >= 500) {
      ErrorLogService.record({
        level: 'error',
        message: (err && err.message) || 'Internal Server Error',
        stack: err && err.stack ? String(err.stack) : undefined,
        source: `${req.method} ${req.originalUrl}`,
        statusCode: status,
        requestId: req.id,
        userId: req.user?.id,
        userRole: req.user?.role,
      });

      // The same failure, pushed. ErrorLogService is the durable record and
      // survives Sentry being unreachable or out of quota; this is the half
      // that actually tells somebody. Deliberately only 5xx — alerting on
      // every 400 trains you to ignore the alerts.
      captureServerError(err, {
        requestId: req.id,
        route: `${req.method} ${req.originalUrl}`,
        statusCode: status,
        userId: req.user?.id,
        userRole: req.user?.role,
      });

      // ErrorLog is PULL -- nobody sees it unless they open the Admin Portal.
      // For the handful of conditions the application marks critical, push as
      // well. Narrow on purpose: alerting on every 500 trains you to ignore it.
      if (err && err.critical) {
        fireCriticalAlert({
          kind: err.critical as CriticalKind,
          message: (err && err.message) || 'Critical condition',
          detail: err.criticalDetail,
          requestId: req.id,
          source: `${req.method} ${req.originalUrl}`,
        });
      }
    }

    // Client errors (4xx) carry a safe, intentional message (e.g. the 403 from
    // refundService and the 400 from crmWebhookService) — surface it with the
    // correct code. Server errors (5xx) are genericized in production to avoid
    // leaking internals; in non-prod we return the message for debugging.
    const message = isClientError
      ? (err && err.message) || 'Bad Request'
      : (isProd ? 'Internal Server Error' : (err && err.message) || 'Internal Server Error');

    const body: any = { error: message, requestId: req.id };
    // Include the stack only outside production to aid local debugging.
    if (!isProd && err && err.stack) body.stack = err.stack;

    res.status(status).json(body);
  });

  // ══════════════════════════════════════════════════════════════
  // Start listening
  // ══════════════════════════════════════════════════════════════
  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`\n ┌─────────────────────────────────────────────┐`);
    console.log(` │ Good Circles v1.0.0-beta                    │`);
    console.log(` │ Server running at http://0.0.0.0:${String(PORT).padEnd(10)}│`);
    console.log(` │ Environment: ${(process.env.NODE_ENV || 'development').padEnd(29)}│`);
    console.log(` └─────────────────────────────────────────────┘\n`);

    // Load feature flags and demo mode from DB
    FeatureFlagService.loadFromDb()
      .then(() => console.log('[Server] Feature flags loaded from DB.'))
      .catch(err => console.error('[Server] Feature flag load error:', err));

    // One-off data migration, not a scheduled job, so it sits above the
    // RUN_BACKGROUND_JOBS gate: a replica that serves requests only must still
    // not be the reason a plaintext tax identifier survives. Idempotent, so
    // every replica running it is harmless.
    backfillTaxIdEncryption().catch(err =>
      console.error('[Server] tax identifier backfill error:', err)
    );

    // Background jobs run IN THIS PROCESS on timers. With more than one replica
    // every digest, sync, sweep and reconcile would run once per replica —
    // duplicate emails, duplicate upstream fetches, duplicate ledger work. There
    // is no leader election here, so scaling out means setting
    // RUN_BACKGROUND_JOBS=false on every replica but one.
    if (process.env.RUN_BACKGROUND_JOBS === 'false') {
      console.log('[Server] RUN_BACKGROUND_JOBS=false — serving requests only, no scheduled jobs.');
      return;
    }

    // Run background tasks after server starts
    console.log('[Server] Starting background tasks...');

    // Watch for SILENCE, not just errors. Inbound mail stopped on 25 November
    // and nothing noticed for three weeks, because a pipeline that delivers
    // nothing looks exactly like a quiet week. Checked at boot and then daily.
    auditAlertRecipient();
    checkInboundSilence().catch(err =>
      console.error('[Server] inbound silence check error:', err)
    );
    setInterval(() => {
      checkInboundSilence().catch(err =>
        console.error('[Server] inbound silence check error:', err)
      );
    }, 6 * 60 * 60 * 1000);

    ReferralService.seedTiers().then(() => {
      console.log('[Server] Referral tiers seeded successfully.');
    }).catch(err => {
      console.error('[Server] Failed to seed referral tiers:', err);
    });

    IrsVerificationService.seedFromPlatformNonprofits().catch(err => {
      console.error('[Server] Failed to seed IRS verification records:', err);
    });

    // IRS EO BMF sync: runs immediately if DB is empty or data is stale,
    // then checks daily and syncs again once the 30-day window elapses.
    IrsVerificationService.syncIfStale().catch(err =>
      console.error('[Server] IRS stale-check error:', err)
    );
    setInterval(() => {
      IrsVerificationService.syncIfStale().catch(err =>
        console.error('[Server] IRS monthly sync error:', err)
      );
    }, 24 * 60 * 60 * 1000);

    // State AG standing: syncs CA registry monthly if CA_AG_REGISTRY_URL is configured
    StateStandingService.syncIfStale().catch(err =>
      console.error('[Server] State standing stale-check error:', err)
    );
    setInterval(() => {
      StateStandingService.syncIfStale().catch(err =>
        console.error('[Server] State standing monthly sync error:', err)
      );
    }, 24 * 60 * 60 * 1000);

    // FFIEC geocoding: nightly batch for merchants missing census tract data (1 req/sec, capped at 100)
    setInterval(() => {
      FfiecGeocodingService.geocodeMissingMerchants().catch(err =>
        console.error('[Server] FFIEC geocoding error:', err)
      );
    }, 24 * 60 * 60 * 1000);

    // Process booking reminders every 15 minutes
    setInterval(async () => {
      try {
        const count = await BookingService.processReminders();
        if (count > 0) console.log(`[Server] Sent ${count} booking reminders.`);
      } catch (err) {
        console.error('[Server] Error processing booking reminders:', err);
      }
    }, 15 * 60 * 1000);

    // Data Coop: Daily Anonymization
    setInterval(async () => {
      try {
        const count = await DataCoopService.collectAnonymizedData();
        if (count > 0) console.log(`[Server] Anonymized ${count} transactions for Data Coop.`);
      } catch (err) {
        console.error('[Server] Error in Data Coop anonymization:', err);
      }
    }, 24 * 60 * 60 * 1000);

    // Data Coop: Weekly Activation Check
    setInterval(async () => {
      try {
        const results = await DataCoopService.evaluateActivationThresholds();
        console.log(`[Server] Evaluated ${results.length} Data Coop activation combinations.`);
      } catch (err) {
        console.error('[Server] Error in Data Coop activation check:', err);
      }
    }, 7 * 24 * 60 * 60 * 1000);

    // Data Coop: Monthly Insight Generation
    setInterval(async () => {
      try {
        await DataCoopService.generateInsights();
        console.log(`[Server] Generated monthly Data Coop insights.`);
      } catch (err) {
        console.error('[Server] Error in Data Coop insight generation:', err);
      }
    }, 24 * 60 * 60 * 1000);

    // Netting: Daily Cycle
    setInterval(async () => {
      try {
        const batch = await NettingService.runNettingCycle();
        if (batch) console.log(`[Server] Netting cycle completed: Batch ${batch.id} (${batch.status})`);
      } catch (err) {
        console.error('[Server] Error in Netting cycle:', err);
      }
    }, 24 * 60 * 60 * 1000);

    // Netting: Weekly Trigger Evaluation
    setInterval(async () => {
      try {
        const activation = await NettingService.evaluateTriggers();
        console.log(`[Server] Evaluated Netting triggers: Active=${activation.isActive}`);
      } catch (err) {
        console.error('[Server] Error evaluating Netting triggers:', err);
      }
    }, 7 * 24 * 60 * 60 * 1000);

    // Coop: Daily Deal Lifecycle
    setInterval(async () => {
      try {
        await CoopService.processDealLifecycles();
        console.log(`[Server] Processed Coop deal lifecycles.`);
      } catch (err) {
        console.error('[Server] Error processing Coop deal lifecycles:', err);
      }
    }, 24 * 60 * 60 * 1000);

    // Coop: Weekly Threshold Evaluation
    setInterval(async () => {
      try {
        await CoopService.evaluateActivationThresholds();
        console.log(`[Server] Evaluated Coop activation thresholds.`);
      } catch (err) {
        console.error('[Server] Error evaluating Coop activation thresholds:', err);
      }
    }, 7 * 24 * 60 * 60 * 1000);

    // Governance: Daily proposal expiry check
    setInterval(async () => {
      try {
        const result = await GovernanceService.expireStaleProposals();
        if (result.count > 0) console.log(`[Server] Expired ${result.count} stale governance proposals.`);
      } catch (err) {
        console.error('[Server] Error expiring governance proposals:', err);
      }
    }, 24 * 60 * 60 * 1000);

    // Nonprofit daily digest: runs once per day, sends digest to nonprofits with donations in last 24h
    const runNonprofitDigest = async () => {
      try {
        const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
        const groups = await prisma.transaction.groupBy({
          by: ['nonprofitId'],
          where: { createdAt: { gte: since } },
          _sum: { nonprofitShare: true },
          _count: { id: true },
        });

        for (const g of groups) {
          const nonprofit = await prisma.nonprofit.findUnique({
            where: { id: g.nonprofitId },
            include: { user: { select: { email: true } } },
          });
          if (!nonprofit || !nonprofit.user.email) continue;

          const topMerchants = await prisma.transaction.groupBy({
            by: ['merchantId'],
            where: { nonprofitId: g.nonprofitId, createdAt: { gte: since } },
            _sum: { nonprofitShare: true },
            orderBy: { _sum: { nonprofitShare: 'desc' } },
            take: 5,
          });
          const merchantIds = topMerchants.map(r => r.merchantId);
          const merchants = await prisma.merchant.findMany({ where: { id: { in: merchantIds } }, select: { id: true, businessName: true } });
          const mMap: Record<string, string> = {};
          merchants.forEach(m => { mMap[m.id] = m.businessName; });

          const now = new Date();
          const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
          const yearStart = new Date(now.getFullYear(), 0, 1);

          const [monthAgg, yearAgg] = await Promise.all([
            prisma.transaction.aggregate({ where: { nonprofitId: g.nonprofitId, createdAt: { gte: monthStart } }, _sum: { nonprofitShare: true } }),
            prisma.transaction.aggregate({ where: { nonprofitId: g.nonprofitId, createdAt: { gte: yearStart } }, _sum: { nonprofitShare: true } }),
          ]);

          await sendNonprofitDailyDigest({
            nonprofitEmail: nonprofit.user.email,
            nonprofitName: nonprofit.orgName,
            donationCount: g._count.id,
            totalAmount: Number(g._sum.nonprofitShare ?? 0),
            topMerchants: topMerchants.map(r => ({ businessName: mMap[r.merchantId] ?? 'Merchant', amount: Number(r._sum.nonprofitShare ?? 0) })),
            monthTotal: Number(monthAgg._sum.nonprofitShare ?? 0),
            yearTotal: Number(yearAgg._sum.nonprofitShare ?? 0),
          });

          await prisma.nonprofitDigestLog.create({
            data: {
              nonprofitId: g.nonprofitId,
              donationCount: g._count.id,
              totalAmount: Number(g._sum.nonprofitShare ?? 0),
            },
          });
        }
        if (groups.length > 0) console.log(`[Server] Sent nonprofit digest to ${groups.length} organization(s).`);
      } catch (err) {
        console.error('[Server] Nonprofit digest error:', err);
      }
    };

    // Run digest daily at ~8am — first run after 10 seconds, then every 24h
    setTimeout(() => {
      runNonprofitDigest();
      setInterval(runNonprofitDigest, 24 * 60 * 60 * 1000);
    }, 10_000);

    // Meridian election weekly ADMIN digest (private demand data). The runner
    // checks ElectionDigestLog and no-ops if one was sent within the last
    // week, so the daily tick is restart-safe and still weekly-cadenced.
    setTimeout(() => {
      runElectionWeeklyDigest();
      setInterval(runElectionWeeklyDigest, 24 * 60 * 60 * 1000);
    }, 20_000);

    // Meridian seed lists: populate from the committed CSVs when the tables
    // are empty (first deploy) so the /meridian ballot works immediately.
    setTimeout(() => { ensureMeridianSeeds(); }, 5_000);

    // Regional Metrics: Monthly Aggregation
    setInterval(async () => {
      try {
        const period = new Date().toISOString().slice(0, 7);
        await RegionalMetricsService.autoDiscoverRegions();
        await RegionalMetricsService.runAggregation(period);
        console.log(`[Server] Monthly regional metrics aggregation completed for ${period}.`);
      } catch (err) {
        console.error('[Server] Error in regional metrics aggregation:', err);
      }
    }, 24 * 60 * 60 * 1000);

    // Error-log retention: prune entries older than 30 days, daily.
    setInterval(async () => {
      try {
        const pruned = await ErrorLogService.pruneOlderThan(30);
        if (pruned > 0) console.log(`[Server] Pruned ${pruned} old error-log entries.`);
      } catch (err) {
        console.error('[Server] Error pruning error logs:', err);
      }
    }, 24 * 60 * 60 * 1000);

    // Data retention (compliance audit H): daily bounded prune of high-volume,
    // low-value rows (webhook idempotency keys, unconverted affiliate clicks).
    // Conservative by design — never touches financial/tax/receipt data. Runs once
    // shortly after boot, then daily.
    setTimeout(() => {
      runDataRetention()
        .then((r) => {
          if (r.processedWebhookEvents || r.unconvertedAffiliateClicks) {
            console.log(`[Server] Data retention: pruned ${r.processedWebhookEvents} webhook events, ${r.unconvertedAffiliateClicks} unconverted clicks.`);
          }
        })
        .catch((err) => console.error('[Server] Data retention error:', err));
      setInterval(async () => {
        try {
          const r = await runDataRetention();
          if (r.processedWebhookEvents || r.unconvertedAffiliateClicks) {
            console.log(`[Server] Data retention: pruned ${r.processedWebhookEvents} webhook events, ${r.unconvertedAffiliateClicks} unconverted clicks.`);
          }
        } catch (err) {
          console.error('[Server] Data retention error:', err);
        }
      }, 24 * 60 * 60 * 1000);
    }, 30_000);

    // Local Dollar Graph: seed from existing transactions shortly after boot, then
    // self-heal daily — guarantees every settled transaction has an edge regardless
    // of which code path created it (append-only; existing edges are never touched).
    setTimeout(() => {
      LocalDollarGraphService.reconcile(2000)
        .then((n) => { if (n > 0) console.log(`[Server] Local Dollar Graph: backfilled ${n} edges on boot.`); })
        .catch((err) => console.error('[Server] LDG boot reconcile error:', err));
    }, 20_000);
    setInterval(async () => {
      try {
        const n = await LocalDollarGraphService.reconcile(2000);
        if (n > 0) console.log(`[Server] Local Dollar Graph: reconciled ${n} edges.`);
      } catch (err) {
        console.error('[Server] LDG reconcile error:', err);
      }
    }, 24 * 60 * 60 * 1000);
  });

  // ── Shutdown and last-resort error handling ─────────────────────────────
  //
  // Railway sends SIGTERM on every deploy. Without a handler the process is
  // killed mid-request, which on a money path can abandon a write between the
  // charge and the ledger entry. Close the listener, let in-flight requests
  // finish, release the database, then exit.
  let shuttingDown = false;
  const shutdown = (signal: string, code = 0) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[Server] ${signal} received — refusing new connections, finishing in-flight requests.`);

    // Hard deadline: a hung request must not hold the deploy open forever.
    const forced = setTimeout(() => {
      console.error('[Server] in-flight requests did not finish within 15s — exiting anyway.');
      process.exit(code || 1);
    }, 15_000);
    forced.unref();

    server.close(async () => {
      try {
        await prisma.$disconnect();
      } catch (err) {
        console.error('[Server] error disconnecting the database:', err);
      }
      clearTimeout(forced);
      console.log('[Server] shut down cleanly.');
      process.exit(code);
    });
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  // An unhandled rejection terminates the process by default in current Node.
  // With eighteen timers doing network work, one transient failure would take
  // the whole server down — and railway.toml caps restarts at 3, so it could
  // stay down. Log it loudly and keep serving; a rejection is a bug to fix, not
  // a reason to drop every other user's request.
  process.on('unhandledRejection', (reason) => {
    console.error('[Server] UNHANDLED REJECTION — process kept alive deliberately:', reason);
  });

  // An uncaught exception is different: the process state is no longer known,
  // so finish what is in flight and let the platform start a clean one.
  process.on('uncaughtException', (err) => {
    console.error('[Server] UNCAUGHT EXCEPTION — shutting down:', err);
    shutdown('uncaughtException', 1);
  });
}

// Idempotent schema guard — creates missing tables and columns before the server
// accepts any requests. Safe to run on every deploy (IF NOT EXISTS / count checks).
async function ensureColumns() {
  // ── New tables (added post-launch; prisma db push may not have run) ──────────
  const tableSql = [
    // Feature flags & demo mode
    `CREATE TABLE IF NOT EXISTS "SystemSetting" (
       "key"       TEXT        NOT NULL,
       "value"     TEXT        NOT NULL,
       "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
       CONSTRAINT "SystemSetting_pkey" PRIMARY KEY ("key")
     )`,

    // Admin audit log
    `CREATE TABLE IF NOT EXISTS "AdminAuditLog" (
       "id"        TEXT        NOT NULL,
       "adminId"   TEXT        NOT NULL,
       "action"    TEXT        NOT NULL,
       "targetId"  TEXT,
       "detail"    TEXT,
       "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
       CONSTRAINT "AdminAuditLog_pkey" PRIMARY KEY ("id")
     )`,

    // Stripe wallet top-up tracking
    `CREATE TABLE IF NOT EXISTS "WalletTopUp" (
       "id"                    TEXT         NOT NULL,
       "userId"                TEXT         NOT NULL,
       "amount"                DECIMAL(10,2) NOT NULL,
       "stripePaymentIntentId" TEXT         NOT NULL,
       "status"                TEXT         NOT NULL DEFAULT 'PENDING',
       "createdAt"             TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
       "completedAt"           TIMESTAMP(3),
       CONSTRAINT "WalletTopUp_pkey"                      PRIMARY KEY ("id"),
       CONSTRAINT "WalletTopUp_stripePaymentIntentId_key" UNIQUE ("stripePaymentIntentId"),
       CONSTRAINT "WalletTopUp_userId_fkey"               FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE
     )`,

    // Nonprofit daily digest scheduling
    `CREATE TABLE IF NOT EXISTS "NonprofitDigestLog" (
       "id"            TEXT         NOT NULL,
       "nonprofitId"   TEXT         NOT NULL,
       "sentAt"        TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
       "donationCount" INTEGER      NOT NULL,
       "totalAmount"   DECIMAL(10,2) NOT NULL,
       CONSTRAINT "NonprofitDigestLog_pkey" PRIMARY KEY ("id")
     )`,

    // Affiliate programs
    `CREATE TABLE IF NOT EXISTS "AffiliateProgram" (
       "id"          TEXT         NOT NULL,
       "name"        TEXT         NOT NULL,
       "platform"    TEXT         NOT NULL,
       "trackingId"  TEXT         NOT NULL,
       "baseCommRate" DECIMAL(5,4) NOT NULL DEFAULT 0.04,
       "logoUrl"     TEXT,
       "isActive"    BOOLEAN      NOT NULL DEFAULT true,
       "createdAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
       CONSTRAINT "AffiliateProgram_pkey" PRIMARY KEY ("id")
     )`,

    // Affiliate product listings
    `CREATE TABLE IF NOT EXISTS "AffiliateListing" (
       "id"          TEXT         NOT NULL,
       "programId"   TEXT         NOT NULL,
       "externalId"  TEXT,
       "title"       TEXT         NOT NULL,
       "description" TEXT,
       "imageUrl"    TEXT,
       "price"       DECIMAL(10,2) NOT NULL,
       "affiliateUrl" TEXT        NOT NULL,
       "category"    TEXT         NOT NULL,
       "upc"         TEXT,
       "commRate"    DECIMAL(5,4),
       "isActive"    BOOLEAN      NOT NULL DEFAULT true,
       "createdBy"   TEXT         NOT NULL,
       "createdAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
       CONSTRAINT "AffiliateListing_pkey"      PRIMARY KEY ("id"),
       CONSTRAINT "AffiliateListing_prog_fkey" FOREIGN KEY ("programId") REFERENCES "AffiliateProgram"("id")
     )`,

    // Affiliate click tracking
    `CREATE TABLE IF NOT EXISTS "AffiliateClick" (
       "id"        TEXT         NOT NULL,
       "listingId" TEXT         NOT NULL,
       "userId"    TEXT,
       "userRole"  TEXT,
       "clickedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
       CONSTRAINT "AffiliateClick_pkey"    PRIMARY KEY ("id"),
       CONSTRAINT "AffiliateClick_lst_fkey" FOREIGN KEY ("listingId") REFERENCES "AffiliateListing"("id")
     )`,

    // Affiliate conversion tracking
    `CREATE TABLE IF NOT EXISTS "AffiliateConversion" (
       "id"            TEXT         NOT NULL,
       "listingId"     TEXT         NOT NULL,
       "clickId"       TEXT         UNIQUE,
       "saleAmount"    DECIMAL(10,2) NOT NULL,
       "commRate"      DECIMAL(5,4) NOT NULL,
       "commTotal"     DECIMAL(10,2) NOT NULL,
       "dafShare"      DECIMAL(10,2) NOT NULL,
       "cdfiShare"     DECIMAL(10,2) NOT NULL DEFAULT 0,
       "platformShare" DECIMAL(10,2) NOT NULL,
       "status"        TEXT         NOT NULL DEFAULT 'PENDING',
       "externalRef"   TEXT,
       "confirmedAt"   TIMESTAMP(3),
       "createdAt"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
       CONSTRAINT "AffiliateConversion_pkey"       PRIMARY KEY ("id"),
       CONSTRAINT "AffiliateConversion_lst_fkey"   FOREIGN KEY ("listingId") REFERENCES "AffiliateListing"("id"),
       CONSTRAINT "AffiliateConversion_click_fkey" FOREIGN KEY ("clickId")   REFERENCES "AffiliateClick"("id")
     )`,

    // System integrity test reports
    `CREATE TABLE IF NOT EXISTS "SystemTestReport" (
       "id"          TEXT         NOT NULL,
       "runAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
       "triggeredBy" TEXT         NOT NULL,
       "durationMs"  INTEGER      NOT NULL,
       "totalTests"  INTEGER      NOT NULL,
       "passed"      INTEGER      NOT NULL,
       "failed"      INTEGER      NOT NULL,
       "warnings"    INTEGER      NOT NULL DEFAULT 0,
       "reportJson"  TEXT         NOT NULL,
       CONSTRAINT "SystemTestReport_pkey" PRIMARY KEY ("id")
     )`,
  ];

  for (const sql of tableSql) {
    try {
      await prisma.$executeRawUnsafe(sql);
    } catch (err: any) {
      console.error(`[Startup] Table migration failed:\n  ${err.message}`);
    }
  }

  // ── Missing columns on existing tables ───────────────────────────────────────
  const columnSql = [
    `ALTER TABLE "Merchant"         ADD COLUMN IF NOT EXISTS "censusTractId"            TEXT`,
    `ALTER TABLE "Merchant"         ADD COLUMN IF NOT EXISTS "isQualifiedInvestmentArea" BOOLEAN NOT NULL DEFAULT false`,
    `ALTER TABLE "Merchant"         ADD COLUMN IF NOT EXISTS "censusTractCheckedAt"      TIMESTAMP(3)`,
    `ALTER TABLE "ProductService"      ADD COLUMN IF NOT EXISTS "upc"       TEXT`,
    `ALTER TABLE "AffiliateListing"    ADD COLUMN IF NOT EXISTS "upc"       TEXT`,
    `ALTER TABLE "AffiliateConversion" ADD COLUMN IF NOT EXISTS "cdfiShare" DECIMAL(10,2) NOT NULL DEFAULT 0`,
    // CDFIPartner automation fields added to schema after initial deploy
    `ALTER TABLE "CDFIPartner" ADD COLUMN IF NOT EXISTS "targetCensusTracts"  TEXT[]       NOT NULL DEFAULT '{}'`,
    `ALTER TABLE "CDFIPartner" ADD COLUMN IF NOT EXISTS "reportingFrequency"  TEXT         NOT NULL DEFAULT 'ANNUAL'`,
    `ALTER TABLE "CDFIPartner" ADD COLUMN IF NOT EXISTS "tlrColumnMapping"    JSONB`,
    `ALTER TABLE "CDFIPartner" ADD COLUMN IF NOT EXISTS "milestoneThreshold"  INTEGER      NOT NULL DEFAULT 50`,
    `ALTER TABLE "CDFIPartner" ADD COLUMN IF NOT EXISTS "firstLossPoolId"     TEXT`,
  ];

  for (const sql of columnSql) {
    try {
      await prisma.$executeRawUnsafe(sql);
    } catch (err: any) {
      console.error(`[Startup] Column migration failed:\n  ${err.message}`);
    }
  }

  // ── Seed affiliate DEMO data (dev/demo environments ONLY) ────────────────────
  // Never runs in production: requires BOTH a non-production NODE_ENV and the
  // explicit SEED_DEMO_DATA=true opt-in. Real programs/tracking tags are
  // entered by the admin in the Affiliate dashboard (AffiliateProgram.trackingId
  // is the single source of truth for tags — no real tag is hardcoded here;
  // 'demo-00' is deliberately not a valid Associates tag).
  try {
    const allowDemoSeed = process.env.NODE_ENV !== 'production' && process.env.SEED_DEMO_DATA === 'true';
    const programCount = allowDemoSeed ? await prisma.affiliateProgram.count() : -1;
    if (allowDemoSeed && programCount === 0) {
      const admin = await prisma.user.findFirst({ where: { role: 'PLATFORM' }, select: { id: true } });
      const adminId = admin?.id ?? 'system';

      const program = await prisma.affiliateProgram.create({
        data: { name: 'Amazon Associates (Demo)', platform: 'AMAZON', trackingId: 'demo-00', baseCommRate: 0.04, isActive: true },
      });

      await prisma.affiliateListing.createMany({
        data: [
          { programId: program.id, externalId: 'B09G9FPHY6', title: 'Anker 65W USB-C Charging Station (4-Port)', description: 'Fast-charge up to 4 devices simultaneously. Compatible with all USB-C devices.', imageUrl: 'https://images.unsplash.com/photo-1591799264318-7e6ef8ddb7ea?w=400&h=400&fit=crop', price: 35.99, affiliateUrl: 'https://www.amazon.com/dp/B09G9FPHY6?tag=demo-00', category: 'Electronics', commRate: 0.04, isActive: true, createdBy: adminId },
          { programId: program.id, externalId: 'B08N5WRWNW', title: 'Kindle Paperwhite (16 GB) — Waterproof E-Reader', description: 'Adjustable warm light, 6.8" display, weeks of battery life.', imageUrl: 'https://images.unsplash.com/photo-1544716278-ca5e3f4abd8c?w=400&h=400&fit=crop', price: 139.99, affiliateUrl: 'https://www.amazon.com/dp/B08N5WRWNW?tag=demo-00', category: 'Electronics', commRate: 0.04, isActive: true, createdBy: adminId },
          { programId: program.id, externalId: 'B07VGRJDFY', title: 'Patagonia Better Sweater Fleece Jacket', description: 'Made from 100% recycled polyester fleece. Fair Trade Certified.', imageUrl: 'https://images.unsplash.com/photo-1591047139829-d91aecb6caea?w=400&h=400&fit=crop', price: 99.00, affiliateUrl: 'https://www.amazon.com/dp/B07VGRJDFY?tag=demo-00', category: 'Clothing', commRate: 0.04, isActive: true, createdBy: adminId },
          { programId: program.id, externalId: 'B09B8YWXDF', title: 'Yoga Mat — Non-Slip, Eco-Friendly, 6mm Thick', description: 'Natural tree rubber base with moisture-wicking top layer. Includes carry strap.', imageUrl: 'https://images.unsplash.com/photo-1601925260368-ae2f83cf8b7f?w=400&h=400&fit=crop', price: 54.99, affiliateUrl: 'https://www.amazon.com/dp/B09B8YWXDF?tag=demo-00', category: 'Sports & Fitness', commRate: 0.04, isActive: true, createdBy: adminId },
          { programId: program.id, externalId: 'B08BHXG144', title: 'Atomic Habits — James Clear (Hardcover)', description: 'The #1 New York Times bestseller on building good habits and breaking bad ones.', imageUrl: 'https://images.unsplash.com/photo-1512820790803-83ca734da794?w=400&h=400&fit=crop', price: 18.99, affiliateUrl: 'https://www.amazon.com/dp/B08BHXG144?tag=demo-00', category: 'Books', commRate: 0.045, isActive: true, createdBy: adminId },
          { programId: program.id, externalId: 'B07D4P3D6K', title: 'Vitafusion Extra Strength Vitamin D3 Gummies (120ct)', description: '3000 IU per serving. Peach, blackberry, and strawberry flavors. No artificial flavors.', imageUrl: 'https://images.unsplash.com/photo-1584308666744-24d5c474f2ae?w=400&h=400&fit=crop', price: 14.49, affiliateUrl: 'https://www.amazon.com/dp/B07D4P3D6K?tag=demo-00', category: 'Health & Wellness', commRate: 0.04, isActive: true, createdBy: adminId },
        ],
      });
      console.log('[Startup] Seeded Amazon Associates affiliate program with 6 demo listings.');
    }
  } catch (err: any) {
    console.error(`[Startup] Affiliate seed failed: ${err.message}`);
  }

  console.log('[Startup] Schema guard complete.');
}

console.log('[Server] Initializing server startup...');
startServer().catch((err) => {
  console.error('[Server] Failed to start server:', err);
});
