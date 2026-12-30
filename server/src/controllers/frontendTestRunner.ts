/**
 * Frontend Integrity Test Runner
 *
 * Uses Playwright (headless Chromium) to navigate the live app as each role,
 * capturing every console.error, unhandled exception, and React crash.
 * Gives the same developer-actionable output as the API runner but for the UI layer.
 */

import { generateTokens } from '../utils/tokenUtils';

// ── Types ─────────────────────────────────────────────────────────────────────

export interface FrontendStep {
  name: string;
  passed: boolean;
  durationMs: number;
  errors: string[];
}

export interface FrontendSuiteResult {
  suite: string;
  role: string;
  userEmail: string;
  passed: boolean;
  steps: FrontendStep[];
  totalDurationMs: number;
}

type Actor = { id: string; email: string; role: string };

// ── Config ────────────────────────────────────────────────────────────────────

const APP_URL = process.env.RAILWAY_PUBLIC_DOMAIN
  ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}`
  : `http://127.0.0.1:${process.env.PORT || 3000}`;

// Console errors that are cosmetic/infrastructure and not user-facing bugs
// Patterns that match cosmetic infrastructure noise (missing static assets,
// service worker, CDN warnings). API paths (/api/...) are never filtered.
const CONSOLE_NOISE_PATTERNS = [
  /favicon/i,
  /icon\.svg/i,
  /sw\.js/i,
  /cdn\.tailwindcss/i,
  /Download error or resource/i,
  /ServiceWorker/i,
  /manifest/i,
  /bad HTTP response code.*404.*fetching the script/i,
  /Failed to register a ServiceWorker/i,
];

// For network responses: suppress 404s on known-missing static assets only
const STATIC_NOISE_PATHS = [
  /favicon/i,
  /icon\.svg/i,
  /\/sw\.js$/i,
  /submark-white/i,
  /\.png$|\.ico$|\.svg$/i,
];

function isNoise(textOrUrl: string): boolean {
  // If it's an API path, never suppress it
  if (/\/api\//i.test(textOrUrl)) return false;
  return CONSOLE_NOISE_PATTERNS.some(p => p.test(textOrUrl)) ||
         STATIC_NOISE_PATHS.some(p => p.test(textOrUrl));
}

// Admin portal sidebar items (from AdminPortalView.tsx menuItems)
const ADMIN_VIEWS = [
  'System Dashboard',
  'User Management',
  'Transaction Monitoring',
  'Financial Overview',
  'Community Fund',
  'System Health',
  'Affiliate Marketplace',
  'Price Sentinel',
  'CDFI Partners',
  'Audit Log',
  'Admin Settings',
  // Added 24 December: the merchant review queue is the only route by which a
  // business can begin trading, and until that day the governance hub rendered
  // a localStorage mock of it. It belongs in a sweep that checks for crashes.
  'Merchant Review',
  'Error Monitor',
];

// ── Core helpers ──────────────────────────────────────────────────────────────

async function withPage(
  browser: import('playwright').Browser,
  token: string | null,
  fn: (page: import('playwright').Page) => Promise<FrontendStep[]>,
): Promise<FrontendStep[]> {
  const ctx = await browser.newContext({
    ignoreHTTPSErrors: true,
    // Capture all console output from the start
  });
  const page = await ctx.newPage();

  const errors: string[] = [];
  page.on('console', msg => {
    if (msg.type() === 'error') {
      const t = msg.text();
      if (!isNoise(t)) errors.push(t);
    }
  });
  page.on('pageerror', err => {
    errors.push(`CRASH: ${err.message}`);
  });
  // Capture actual URL on any 4xx/5xx response so console errors are identifiable
  page.on('response', res => {
    const status = res.status();
    if (status >= 400 && !isNoise(res.url())) {
      errors.push(`HTTP ${status} ${res.url()}`);
    }
  });

  try {
    // Navigate to app, inject token, then reload so React reads it
    await page.goto(APP_URL, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    if (token) {
      await page.evaluate((tok: string) => localStorage.setItem('gc_auth_token', tok), token);
      await page.reload({ waitUntil: 'networkidle', timeout: 30_000 });
    }
    // Clear accumulated errors before the test steps (auth itself may 401 on synthetic users)
    errors.length = 0;

    return await fn(page);
  } catch (err: any) {
    return [{ name: 'page-setup', passed: false, durationMs: 0, errors: [`Setup failed: ${err.message}`] }];
  } finally {
    await ctx.close();
  }
}

async function step(
  page: import('playwright').Page,
  name: string,
  fn: (page: import('playwright').Page) => Promise<void>,
  pageErrors: string[],
): Promise<FrontendStep> {
  const t0 = Date.now();
  const before = pageErrors.length;
  let stepError: string | undefined;

  try {
    await fn(page);
    // Give React 3 s to render and make API calls
    await page.waitForTimeout(3_000);
  } catch (err: any) {
    stepError = err.message;
  }

  const captured = pageErrors.slice(before);
  if (stepError) captured.push(stepError);

  return {
    name,
    passed: captured.length === 0,
    durationMs: Date.now() - t0,
    errors: captured,
  };
}

/**
 * Dismiss anything modal that a fresh browser profile opens on arrival.
 *
 * A merchant's first visit opens MerchantWelcomeKit, whose backdrop is
 * `absolute inset-0 bg-black/70` over the whole viewport. That is correct modal
 * behaviour -- a real merchant closes it and never sees it again, because the
 * "seen" flag is stored per browser. But every test run gets a brand new
 * browser profile, so the runner met it every time and Playwright reported
 * `<div class="absolute inset-0 bg-black/70 backdrop-blur-sm"> ... intercepts
 * pointer events` against the menu toggle. Four merchant navigation steps
 * failed on a modal that was working exactly as designed.
 */
async function dismissFirstRunModals(page: import('playwright').Page): Promise<void> {
  // Named precisely. A bare "Close" would also hit whatever drawer or dialog a
  // page legitimately has open, since this runs before every navigation click.
  const closers = ['Close the welcome kit'];
  for (const name of closers) {
    const btn = page.getByRole('button', { name, exact: true }).first();
    if (await btn.isVisible({ timeout: 1_000 }).catch(() => false)) {
      await btn.click({ timeout: 3_000 }).catch(() => {});
      await page.waitForTimeout(250);
    }
  }
}

/**
 * The app's navigation lives inside `{isMenuOpen && ...}` and starts closed, so
 * every nav entry is absent from the DOM until the hamburger is pressed. Each
 * entry also closes the menu again when clicked, so it has to be reopened
 * before the next one.
 */
async function openNav(page: import('playwright').Page): Promise<void> {
  await dismissFirstRunModals(page);
  const toggle = page.getByRole('button', { name: 'Toggle menu' });
  if (!(await toggle.isVisible({ timeout: 5_000 }).catch(() => false))) {
    throw new Error('The navigation toggle ("Toggle menu") was not found.');
  }
  await toggle.click({ timeout: 5_000 });
}

/**
 * Click a navigation entry, and FAIL if it is not there.
 *
 * This used to be: look for the label, and click it only `if (visible)`. A
 * label that did not exist made `visible` false, the function returned without
 * doing anything, and the step was recorded as passed. Every "Navigate to: X"
 * for a label this app does not have -- and the lists held several, including
 * "Wallet" months after the wallet was deleted -- reported green while
 * navigating nowhere. The one that failed, "Dashboard", failed only because the
 * word happened to appear in some other visible element that could not be
 * clicked. A navigation test that cannot fail is worse than no test.
 */
async function clickNav(
  page: import('playwright').Page,
  label: string,
): Promise<void> {
  await openNav(page);

  const locator = page.getByRole('button', { name: label, exact: true }).or(
    page.getByRole('link', { name: label, exact: true }),
  ).first();

  if (!(await locator.isVisible({ timeout: 5_000 }).catch(() => false))) {
    throw new Error(`No navigation control named "${label}" is reachable from the menu.`);
  }
  await locator.click({ timeout: 5_000 });
}

/** For non-navigation controls on a page, where absence is still a failure. */
async function tryClick(
  page: import('playwright').Page,
  label: string,
): Promise<void> {
  const locator = page.getByRole('button', { name: label }).or(
    page.getByRole('link', { name: label }),
  ).or(
    page.getByText(label, { exact: true }),
  ).first();

  if (!(await locator.isVisible({ timeout: 5_000 }).catch(() => false))) {
    throw new Error(`No control named "${label}" was found on the page.`);
  }
  await locator.click({ timeout: 5_000 });
}

// ── Suite runners ─────────────────────────────────────────────────────────────

async function publicSuite(browser: import('playwright').Browser): Promise<FrontendSuiteResult> {
  const t0 = Date.now();
  const errors: string[] = [];

  const steps = await withPage(browser, null, async page => {
    page.on('console', msg => { if (msg.type() === 'error' && !isNoise(msg.text())) errors.push(msg.text()); });
    page.on('pageerror', err => errors.push(`CRASH: ${err.message}`));
    page.on('response', res => { if (res.status() >= 400 && !isNoise(res.url())) errors.push(`HTTP ${res.status()} ${res.url()}`); });

    const results: FrontendStep[] = [];

    results.push(await step(page, 'Landing page renders without crash', async () => {
      await page.waitForSelector('body', { timeout: 10_000 });
    }, errors));

    results.push(await step(page, 'View Community Impact modal', async p => {
      await tryClick(p, 'View Community Impact');
    }, errors));

    return results;
  });

  const passed = steps.every(s => s.passed);
  return { suite: 'Public', role: 'PUBLIC', userEmail: 'anonymous', passed, steps, totalDurationMs: Date.now() - t0 };
}

async function roleSuite(
  browser: import('playwright').Browser,
  suiteName: string,
  actor: Actor,
  navClicks: string[],
): Promise<FrontendSuiteResult> {
  const t0 = Date.now();
  const { accessToken: token } = generateTokens({ ...actor, totpEnabledAt: new Date() });
  const errors: string[] = [];

  const steps = await withPage(browser, token, async page => {
    page.on('console', msg => { if (msg.type() === 'error' && !isNoise(msg.text())) errors.push(msg.text()); });
    page.on('pageerror', err => errors.push(`CRASH: ${err.message}`));
    page.on('response', res => { if (res.status() >= 400 && !isNoise(res.url())) errors.push(`HTTP ${res.status()} ${res.url()}`); });

    const results: FrontendStep[] = [];

    results.push(await step(page, `${suiteName} dashboard initial render`, async () => {
      await page.waitForSelector('body', { timeout: 10_000 });
    }, errors));

    for (const label of navClicks) {
      results.push(await step(page, `Navigate to: ${label}`, async p => {
        await clickNav(p, label);
      }, errors));
    }

    return results;
  });

  const passed = steps.every(s => s.passed);
  return { suite: suiteName, role: actor.role, userEmail: actor.email, passed, steps, totalDurationMs: Date.now() - t0 };
}

async function adminSuite(
  browser: import('playwright').Browser,
  actor: Actor,
): Promise<FrontendSuiteResult> {
  const t0 = Date.now();
  const { accessToken: token } = generateTokens({ ...actor, totpEnabledAt: new Date() });
  const errors: string[] = [];

  const steps = await withPage(browser, token, async page => {
    page.on('console', msg => { if (msg.type() === 'error' && !isNoise(msg.text())) errors.push(msg.text()); });
    page.on('pageerror', err => errors.push(`CRASH: ${err.message}`));
    page.on('response', res => { if (res.status() >= 400 && !isNoise(res.url())) errors.push(`HTTP ${res.status()} ${res.url()}`); });

    const results: FrontendStep[] = [];

    results.push(await step(page, 'Admin portal initial render', async () => {
      await page.waitForSelector('body', { timeout: 10_000 });
    }, errors));

    /**
     * Signing in as a platform admin lands on the marketplace, not the portal.
     * The portal is a separate view, opened by "Enter Admin Portal" on the
     * Admin Control Center card. This suite never clicked it, so every "Admin
     * view: X" step was looking for a sidebar that was not on screen -- and all
     * twelve passed anyway, because the old helper treated "not found" as
     * success. They turned red the moment it stopped doing that, which is how
     * this was finally visible.
     */
    results.push(await step(page, 'Enter the admin portal', async p => {
      await dismissFirstRunModals(p);
      await tryClick(p, 'Enter Admin Portal');
      await p.getByRole('button', { name: 'System Dashboard' }).first()
        .waitFor({ state: 'visible', timeout: 10_000 });
    }, errors));

    // Click through every sidebar item and check for crashes
    for (const label of ADMIN_VIEWS) {
      results.push(await step(page, `Admin view: ${label}`, async p => {
        await tryClick(p, label);
      }, errors));
    }

    return results;
  });

  const passed = steps.every(s => s.passed);
  return { suite: 'Admin Portal', role: 'PLATFORM', userEmail: actor.email, passed, steps, totalDurationMs: Date.now() - t0 };
}

// ── Main export ───────────────────────────────────────────────────────────────

export async function runFrontendTests(actors: {
  neighbor: Actor;
  merchant: Actor;
  nonprofit: Actor;
  platform: Actor;
}): Promise<{ results: FrontendSuiteResult[]; setupError?: string }> {
  let chromium: import('playwright').BrowserType;
  try {
    ({ chromium } = await import('playwright'));
  } catch {
    return { results: [], setupError: 'Playwright not available — run `npx playwright install chromium` on the server' };
  }

  let browser: import('playwright').Browser;
  try {
    browser = await chromium.launch({
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
      headless: true,
    });
  } catch (err: any) {
    return { results: [], setupError: `Failed to launch Chromium: ${err.message}` };
  }

  const results: FrontendSuiteResult[] = [];

  try {
    results.push(await publicSuite(browser));

    // These must be the labels App.tsx actually renders. The previous lists
    // asked for "Wallet" (deleted on 22 December), "Ledger" (it is "Public
    // Ledger"), "Dashboard" (it is "Merchant Portal"), and "Listings",
    // "Bookings", "Analytics", "Transactions", "Referrals" and "Payouts",
    // none of which are navigation entries. Every one of them passed anyway,
    // because the old helper treated "not found" as success.
    results.push(await roleSuite(browser, 'Neighbor', actors.neighbor, [
      'Marketplace', 'Public Ledger', 'Orders', 'Causes', 'Leaderboard',
    ]));

    results.push(await roleSuite(browser, 'Merchant', actors.merchant, [
      'Merchant Portal', 'Schedule', 'Incentives', 'Tax Center',
    ]));

    results.push(await roleSuite(browser, 'Nonprofit', actors.nonprofit, [
      'Nonprofit Portal', 'Refer a Merchant', 'Tax Center',
    ]));

    results.push(await adminSuite(browser, actors.platform));
  } finally {
    await browser.close();
  }

  return { results };
}
