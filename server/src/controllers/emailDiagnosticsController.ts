import { Response } from 'express';
import { prisma } from '../lib/prisma';
import { AuthRequest } from '../middleware/authMiddleware';
import { logger } from '../utils/logger';
import { linkInboundReply } from '../services/emailCampaignService';

/**
 * Email deliverability diagnostics.
 *
 * Why this exists: a single hard bounce or spam complaint writes a permanent
 * row into EmailSuppression (see emailCampaignService, webhook handler). From
 * that moment every tracked send to that address is skipped — and sendEmail
 * still returns true, so nothing upstream reports a failure. Before this
 * endpoint there was no way to see that an address had been suppressed, and no
 * way to clear it, so mail could stop reaching someone with no visible cause.
 */

/** GET /api/admin/email/suppressions — who is currently blocked, and why. */
export async function getSuppressions(req: AuthRequest, res: Response) {
  const rows = await prisma.emailSuppression.findMany({
    orderBy: { createdAt: 'desc' },
    take: 500,
  });
  const globalUnsubscribes = await prisma.emailUnsubscribe.findMany({
    where: { category: null },
    orderBy: { createdAt: 'desc' },
    take: 500,
  });
  res.json({
    suppressions: rows.map((r) => ({
      emailAddress: r.emailAddress,
      reason: r.reason,
      createdAt: r.createdAt,
    })),
    globalUnsubscribes: globalUnsubscribes.map((u) => ({
      emailAddress: u.emailAddress,
      reason: u.reason,
      createdAt: u.createdAt,
    })),
    note:
      'An address in either list receives no tracked mail. Suppressions are written automatically by the Resend webhook on a hard bounce or spam complaint and never expire on their own.',
  });
}

/**
 * GET /api/admin/email/deliverability?address=someone@example.com
 * Everything known about mail to one address: whether it is blocked, and the
 * delivery status of recent sends.
 */
export async function getDeliverability(req: AuthRequest, res: Response) {
  const address = String(req.query.address || '').trim().toLowerCase();
  if (!address || !address.includes('@')) {
    return res.status(400).json({ error: 'An ?address= query parameter is required.' });
  }

  const [suppression, globalUnsub, categoryUnsubs, recipients] = await Promise.all([
    prisma.emailSuppression.findUnique({ where: { emailAddress: address } }),
    prisma.emailUnsubscribe.findFirst({ where: { emailAddress: address, category: null } }),
    prisma.emailUnsubscribe.findMany({ where: { emailAddress: address, NOT: { category: null } } }),
    prisma.emailRecipient.findMany({
      where: { emailAddress: address },
      orderBy: { sentAt: 'desc' },
      take: 50,
      include: { campaign: { select: { subject: true, type: true, triggerSource: true, fromAddress: true } } },
    }),
  ]);

  const blocked = !!suppression || !!globalUnsub;

  res.json({
    address,
    blocked,
    blockedBecause: suppression
      ? `Suppressed (${suppression.reason}) on ${suppression.createdAt.toISOString()}`
      : globalUnsub
        ? `Globally unsubscribed on ${globalUnsub.createdAt.toISOString()}`
        : null,
    categoryUnsubscribes: categoryUnsubs.map((u) => u.category),
    recentSends: recipients.map((r) => ({
      sentAt: r.sentAt,
      status: r.status,
      subject: r.campaign?.subject ?? null,
      type: r.campaign?.type ?? null,
      triggerSource: r.campaign?.triggerSource ?? null,
      fromAddress: r.campaign?.fromAddress ?? null,
      resendId: r.resendId,
      deliveredAt: r.deliveredAt,
      bouncedAt: r.bouncedAt,
      complainedAt: r.complainedAt,
      errorMessage: r.errorMessage,
    })),
    howToRead: blocked
      ? 'This address is blocked, so tracked mail to it is skipped silently. Clear it with DELETE /api/admin/email/suppressions/<address> to resume delivery.'
      : 'This address is not blocked. A send that shows SENT but never DELIVERED was accepted by Resend and then not delivered — check the recipient mail provider (spam placement) rather than this platform.',
  });
}

/** DELETE /api/admin/email/suppressions/:address — unblock an address. */
export async function deleteSuppression(req: AuthRequest, res: Response) {
  const address = decodeURIComponent(String(req.params.address || '')).trim().toLowerCase();
  if (!address || !address.includes('@')) {
    return res.status(400).json({ error: 'A valid address is required.' });
  }

  const removedSuppression = await prisma.emailSuppression
    .delete({ where: { emailAddress: address } })
    .catch(() => null);
  const removedUnsub = await prisma.emailUnsubscribe.deleteMany({
    where: { emailAddress: address, category: null },
  });

  if (!removedSuppression && removedUnsub.count === 0) {
    return res.status(404).json({ error: 'That address is not currently suppressed or unsubscribed.' });
  }

  // Deliberately audited: clearing a suppression resumes mail to an address
  // that previously bounced or complained, which carries a sender-reputation
  // cost if the bounce was genuine.
  logger.warn('[EmailAdmin] suppression cleared', {
    address,
    clearedSuppression: !!removedSuppression,
    clearedGlobalUnsubscribes: removedUnsub.count,
    by: req.user?.id ?? 'unknown',
  });

  res.json({
    address,
    cleared: true,
    clearedSuppression: removedSuppression ? removedSuppression.reason : null,
    clearedGlobalUnsubscribes: removedUnsub.count,
    warning:
      'If the original bounce was genuine, mail to this address will bounce again and harm sender reputation. Confirm the mailbox exists before relying on it.',
  });
}

/* ───────────────────────────────────────────────────────────────────────────
   Webhook backlog recovery.

   When the service is unreachable — a suspended deployment, a bad deploy —
   Resend retries each webhook on a backoff schedule and then DISABLES the
   endpoint after repeated failures. Re-enabling it does not backfill: every
   event that failed in the meantime stays undelivered, so inbound email simply
   never arrives and nothing says so.

   Resend's dashboard replays one message at a time, which is not a serious
   option for weeks of backlog. These two endpoints list what failed and replay
   it in bulk. Replay is safe to repeat: the inbound handler dedupes on the
   Resend message id.
   ─────────────────────────────────────────────────────────────────────────── */

const RESEND_API = 'https://api.resend.com';

interface ResendEvent {
  id: string;
  type: string;
  created_at: string;
  status: 'success' | 'failed' | 'attempting' | 'pending';
}

function resendKey(): string {
  const key = process.env.RESEND_API_KEY;
  if (!key) throw Object.assign(new Error('RESEND_API_KEY is not configured.'), { statusCode: 503 });
  return key;
}

interface ResendWebhook {
  id: string;
  endpoint: string;
  events?: string[];
  status?: string;
}

async function listWebhooks(): Promise<ResendWebhook[]> {
  const key = resendKey();
  const r = await fetch(`${RESEND_API}/webhooks?limit=100`, {
    headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
  });
  if (!r.ok) {
    const text = await r.text().catch(() => '');
    throw Object.assign(
      new Error(`Resend returned ${r.status} listing webhooks: ${text.slice(0, 300)}`),
      { statusCode: 502 },
    );
  }
  const body = (await r.json()) as { data?: ResendWebhook[] };
  return body.data ?? [];
}

/**
 * Accept either a webhook id or the endpoint URL as configured in Resend, so
 * the caller never has to dig an opaque id out of a dashboard URL. Matching
 * ignores a trailing slash and is case-insensitive on the host.
 */
async function resolveWebhookId(webhookId: string, endpointUrl: string): Promise<string> {
  if (webhookId) return webhookId;
  const want = endpointUrl.trim().replace(/\/+$/, '').toLowerCase();
  const hooks = await listWebhooks();
  const hit = hooks.find((h) => (h.endpoint || '').trim().replace(/\/+$/, '').toLowerCase() === want);
  if (!hit) {
    throw Object.assign(
      new Error(
        `No Resend webhook matches ${endpointUrl}. Configured endpoints: ${
          hooks.map((h) => h.endpoint).join(', ') || '(none)'
        }`,
      ),
      { statusCode: 404 },
    );
  }
  return hit.id;
}

/** GET /api/admin/email/webhooks — the endpoints Resend has, and their state. */
export async function getWebhooks(req: AuthRequest, res: Response) {
  try {
    const hooks = await listWebhooks();
    res.json({
      webhooks: hooks.map((h) => ({
        id: h.id,
        endpoint: h.endpoint,
        status: h.status ?? null,
        events: h.events ?? [],
        looksInbound: (h.events ?? []).includes('email.received'),
      })),
      note:
        'A disabled endpoint silently drops every event until re-enabled, and does not backfill. Use replay-failed to recover what was missed.',
    });
  } catch (err: any) {
    res.status(err.statusCode || 502).json({ error: err.message });
  }
}

/** Walk the event list newest-first, stopping once older than `since`. */
async function collectEvents(webhookId: string, since: Date, hardCap = 1000): Promise<ResendEvent[]> {
  const key = resendKey();
  const out: ResendEvent[] = [];
  let after: string | undefined;

  while (out.length < hardCap) {
    const url = new URL(`${RESEND_API}/webhooks/${encodeURIComponent(webhookId)}/events`);
    url.searchParams.set('limit', '100');
    if (after) url.searchParams.set('after', after);

    const r = await fetch(url, { headers: { Authorization: `Bearer ${key}` } });
    if (!r.ok) {
      const text = await r.text().catch(() => '');
      throw Object.assign(
        new Error(`Resend returned ${r.status} listing events: ${text.slice(0, 300)}`),
        { statusCode: r.status === 404 ? 404 : 502 },
      );
    }
    const body = (await r.json()) as { data?: ResendEvent[]; has_more?: boolean };
    const page = body.data ?? [];
    if (page.length === 0) break;

    let reachedCutoff = false;
    for (const ev of page) {
      if (new Date(ev.created_at) < since) { reachedCutoff = true; break; }
      out.push(ev);
    }
    if (reachedCutoff || !body.has_more) break;
    after = page[page.length - 1].id;
  }
  return out;
}

/**
 * POST /api/admin/email/replay-failed
 * Body: { webhookId, since?, type?, confirm? }
 *
 * Defaults to a DRY RUN: it reports what it would replay and changes nothing.
 * Pass confirm: true to actually replay.
 */
export async function replayFailedWebhookEvents(req: AuthRequest, res: Response) {
  const webhookIdInput = String(req.body?.webhookId || '').trim();
  const endpointUrl = String(req.body?.endpointUrl || '').trim();
  if (!webhookIdInput && !endpointUrl) {
    return res.status(400).json({
      error: 'Pass either webhookId or endpointUrl (the endpoint URL as configured in Resend).',
    });
  }

  let webhookId: string;
  try {
    webhookId = await resolveWebhookId(webhookIdInput, endpointUrl);
  } catch (err: any) {
    return res.status(err.statusCode || 502).json({ error: err.message });
  }

  // Default window: 45 days, comfortably covering a long unnoticed outage.
  const since = req.body?.since ? new Date(req.body.since) : new Date(Date.now() - 45 * 24 * 3600 * 1000);
  if (Number.isNaN(since.getTime())) {
    return res.status(400).json({ error: 'since must be a valid date.' });
  }
  const typeFilter = req.body?.type ? String(req.body.type) : null;
  const confirm = req.body?.confirm === true;

  let events: ResendEvent[];
  try {
    events = await collectEvents(webhookId, since);
  } catch (err: any) {
    return res.status(err.statusCode || 502).json({ error: err.message });
  }

  const failed = events.filter(
    (e) => e.status === 'failed' && (!typeFilter || e.type === typeFilter),
  );

  const summary = {
    webhookId,
    since: since.toISOString(),
    typeFilter,
    eventsInspected: events.length,
    failedFound: failed.length,
    byType: failed.reduce<Record<string, number>>((acc, e) => {
      acc[e.type] = (acc[e.type] || 0) + 1;
      return acc;
    }, {}),
    oldestFailed: failed.length ? failed[failed.length - 1].created_at : null,
    newestFailed: failed.length ? failed[0].created_at : null,
  };

  if (!confirm) {
    return res.json({
      ...summary,
      dryRun: true,
      note: 'Nothing was replayed. Send the same request with confirm: true to replay these.',
    });
  }

  // Replay oldest first so the inbox rebuilds in chronological order, and pace
  // the calls so a long backlog does not trip Resend's rate limits.
  const key = resendKey();
  const ordered = [...failed].reverse();
  const replayed: string[] = [];
  const errors: { eventId: string; error: string }[] = [];

  for (const ev of ordered) {
    try {
      const r = await fetch(
        `${RESEND_API}/webhooks/${encodeURIComponent(webhookId)}/events/${encodeURIComponent(ev.id)}/replay`,
        { method: 'POST', headers: { Authorization: `Bearer ${key}` } },
      );
      if (r.ok) replayed.push(ev.id);
      else errors.push({ eventId: ev.id, error: `HTTP ${r.status} ${(await r.text().catch(() => '')).slice(0, 160)}` });
    } catch (err: any) {
      errors.push({ eventId: ev.id, error: err?.message ?? 'request failed' });
    }
    await new Promise((resolve) => setTimeout(resolve, 120));
  }

  logger.warn('[EmailAdmin] webhook backlog replayed', {
    webhookId,
    requested: ordered.length,
    replayed: replayed.length,
    failed: errors.length,
    by: req.user?.id ?? 'unknown',
  });

  res.json({
    ...summary,
    dryRun: false,
    replayedCount: replayed.length,
    errorCount: errors.length,
    errors: errors.slice(0, 20),
    note: 'Replays are queued by Resend and arrive shortly. Duplicates are ignored by the inbound handler, so this is safe to run again.',
  });
}

/* ───────────────────────────────────────────────────────────────────────────
   Inbound backfill — the authoritative recovery path.

   Webhook replay can only recover events that still exist, and once an
   endpoint is disabled Resend stops attempting delivery to it, so no event is
   recorded at all for mail that arrived afterwards. Replay therefore recovers
   part of an outage, not all of it.

   Resend stores every received email regardless of webhook state, and exposes
   it: GET /emails/receiving lists them, GET /emails/receiving/:id returns the
   body. Reconciling our table against that list recovers the whole gap and is
   idempotent, because anything already stored is skipped by resendId.
   ─────────────────────────────────────────────────────────────────────────── */

interface ReceivedRef { id: string; created_at?: string; subject?: string; from?: string; to?: string | string[] }

function splitFrom(raw: string): { name: string | null; address: string } {
  const m = (raw || '').match(/^(.*?)\s*<([^>]+)>$/);
  if (m) return { name: m[1].replace(/^"|"$/g, '').trim() || null, address: m[2].trim() };
  return { name: null, address: (raw || '').trim() };
}

/**
 * POST /api/admin/email/backfill-inbound
 * Body: { since?, confirm?, max? }
 *
 * Dry run by default: reports which received emails are missing locally.
 */
export async function backfillInbound(req: AuthRequest, res: Response) {
  let key: string;
  try { key = resendKey(); } catch (err: any) { return res.status(503).json({ error: err.message }); }

  const since = req.body?.since ? new Date(req.body.since) : new Date(Date.now() - 60 * 24 * 3600 * 1000);
  if (Number.isNaN(since.getTime())) return res.status(400).json({ error: 'since must be a valid date.' });
  const confirm = req.body?.confirm === true;
  const max = Math.min(Number(req.body?.max) || 500, 1000);

  // 1. Enumerate what Resend holds, newest first, back to `since`.
  const refs: ReceivedRef[] = [];
  let after: string | undefined;
  try {
    while (refs.length < max) {
      const url = new URL(`${RESEND_API}/emails/receiving`);
      url.searchParams.set('limit', '100');
      if (after) url.searchParams.set('after', after);
      const r = await fetch(url, { headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' } });
      if (!r.ok) {
        const text = await r.text().catch(() => '');
        return res.status(502).json({ error: `Resend returned ${r.status} listing received emails: ${text.slice(0, 300)}` });
      }
      const body = (await r.json()) as { data?: ReceivedRef[]; has_more?: boolean };
      const page = body.data ?? [];
      if (!page.length) break;

      let cutoff = false;
      for (const ref of page) {
        if (ref.created_at && new Date(ref.created_at) < since) { cutoff = true; break; }
        refs.push(ref);
      }
      if (cutoff || !body.has_more) break;
      after = page[page.length - 1].id;
    }
  } catch (err: any) {
    return res.status(502).json({ error: `Could not list received emails: ${err?.message ?? 'request failed'}` });
  }

  // 2. Which of those are missing from our table?
  const ids = refs.map((r) => r.id);
  const present = ids.length
    ? await prisma.inboundEmail.findMany({ where: { resendId: { in: ids } }, select: { resendId: true } })
    : [];
  const have = new Set(present.map((p) => p.resendId));
  const missing = refs.filter((r) => !have.has(r.id));

  const summary = {
    since: since.toISOString(),
    resendHolds: refs.length,
    alreadyStored: refs.length - missing.length,
    missingLocally: missing.length,
    oldestMissing: missing.length ? missing[missing.length - 1].created_at ?? null : null,
    newestMissing: missing.length ? missing[0].created_at ?? null : null,
  };

  if (!confirm) {
    return res.json({
      ...summary,
      dryRun: true,
      preview: missing.slice(0, 25).map((m) => ({ id: m.id, at: m.created_at ?? null, subject: m.subject ?? null, from: m.from ?? null })),
      note: 'Nothing was written. Send the same request with confirm: true to import these.',
    });
  }

  // 3. Fetch each missing email's content and store it.
  const imported: string[] = []; const errors: { id: string; error: string }[] = [];
  for (const ref of [...missing].reverse()) {   // oldest first
    try {
      const r = await fetch(`${RESEND_API}/emails/receiving/${encodeURIComponent(ref.id)}`, {
        headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
      });
      if (!r.ok) { errors.push({ id: ref.id, error: `HTTP ${r.status}` }); continue; }
      const full = (await r.json()) as any;

      const rawFrom = full?.headers?.from || full?.from || ref.from || '';
      const { name: fromName, address: fromAddress } = splitFrom(String(rawFrom));
      const toRaw = full?.to ?? ref.to ?? 'support@goodcircles.org';
      const toAddress = Array.isArray(toRaw) ? toRaw[0] : String(toRaw);

      // Re-check immediately before writing: a live webhook may have delivered
      // this same message while the backfill was running.
      const race = await prisma.inboundEmail.findFirst({ where: { resendId: ref.id }, select: { id: true } });
      if (race) continue;

      const created = await prisma.inboundEmail.create({
        data: {
          resendId: ref.id,
          fromAddress: fromAddress || 'unknown@unknown.invalid',
          fromName,
          toAddress,
          subject: full?.subject ?? ref.subject ?? '(no subject)',
          textBody: full?.text ?? null,
          htmlBody: full?.html ?? null,
        },
      });
      await linkInboundReply(created.id, fromAddress).catch(() => undefined);
      imported.push(ref.id);
    } catch (err: any) {
      errors.push({ id: ref.id, error: err?.message ?? 'failed' });
    }
    await new Promise((resolve) => setTimeout(resolve, 120));
  }

  logger.warn('[EmailAdmin] inbound backfill run', {
    since: since.toISOString(), missing: missing.length, imported: imported.length,
    errors: errors.length, by: req.user?.id ?? 'unknown',
  });

  res.json({
    ...summary, dryRun: false, importedCount: imported.length,
    errorCount: errors.length, errors: errors.slice(0, 20),
    note: 'Safe to run again: anything already stored is skipped.',
  });
}
