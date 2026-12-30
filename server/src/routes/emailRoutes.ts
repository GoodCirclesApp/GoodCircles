import { Router } from 'express';
import { Resend } from 'resend';
import { sendEmail } from '../services/emailService';
import { handleDeliveryEvent, isSuppressed } from '../services/emailCampaignService';
import { wrap, FROM_ADDRESSES } from '../services/emailLayoutService';
import * as ec from '../controllers/emailCampaignController';
import { authenticateToken, authorizeRole, blockViewOnly } from '../middleware/authMiddleware';

const router = Router();
const resend = new Resend(process.env.RESEND_API_KEY);
// Delivery webhook is a separate Resend endpoint from the inbound one, so it has its
// own signing secret. Falls back to the shared RESEND_WEBHOOK_SECRET if not set.
const WEBHOOK_SECRET = process.env.RESEND_DELIVERY_WEBHOOK_SECRET ?? process.env.RESEND_WEBHOOK_SECRET ?? '';

// ── Resend delivery webhook (UNAUTHENTICATED) ────────────────────────────────
// Raw body is registered for this path in server.ts (before express.json) so the
// Svix signature can be verified. Updates per-recipient delivery state. Must be
// declared BEFORE the authenticateToken middleware below.
// POST /api/email/webhook/resend
router.post('/webhook/resend', async (req, res) => {
  try {
    const rawBody = Buffer.isBuffer(req.body) ? req.body.toString() : JSON.stringify(req.body);

    // When the signing secret is configured, HARD-REJECT unsigned or forged
    // requests (compliance audit A3) so delivery/suppression state cannot be
    // poisoned by a spoofed payload. Previously this only warned and processed
    // the event anyway. When the secret is unset (prod webhook not yet
    // provisioned) we preserve prior best-effort behavior.
    if (WEBHOOK_SECRET) {
      const svixId        = req.headers['svix-id'] as string;
      const svixTimestamp = req.headers['svix-timestamp'] as string;
      const svixSignature = req.headers['svix-signature'] as string;
      if (!svixId || !svixTimestamp || !svixSignature) {
        console.warn('[EmailWebhook] rejected: missing Svix signature headers');
        return res.status(401).json({ error: 'Missing signature' });
      }
      try {
        resend.webhooks.verify({
          payload:       rawBody,
          headers:       { id: svixId, timestamp: svixTimestamp, signature: svixSignature },
          webhookSecret: WEBHOOK_SECRET,
        });
      } catch (verifyErr) {
        console.warn('[EmailWebhook] rejected: signature verification failed:', verifyErr);
        return res.status(401).json({ error: 'Invalid signature' });
      }
    }

    let parsed: any = {};
    try { parsed = JSON.parse(rawBody); } catch { /* ignore */ }
    await handleDeliveryEvent(parsed);
    res.status(200).json({ ok: true });
  } catch (err) {
    console.error('[EmailWebhook] error:', err);
    // Always 200 so Resend does not enter a retry storm over our processing errors.
    res.status(200).json({ ok: true });
  }
});

// ── Public unsubscribe (no auth) — signed token from marketing footer ────────
// GET  /api/email/unsubscribe?token=...  (human click → confirmation page)
// POST /api/email/unsubscribe?token=...  (RFC 8058 one-click from List-Unsubscribe)
router.get('/unsubscribe', ec.getUnsubscribe);
router.post('/unsubscribe', ec.postUnsubscribe);

// ── Everything below requires authentication ─────────────────────────────────
router.use(authenticateToken);

// ...and staff. This was authenticateToken alone, so ANY signed-in member --
// a neighbour with a free account -- could read campaign recipient lists and
// POST /api/email/send arbitrary {to, subject, html} from the Good Circles
// domain. blockViewOnly only ever rejected PLATFORM_VIEWER, so it did not
// stand in their way. Individual mutating routes keep blockViewOnly below,
// which is what holds a read-only staff account to reads.
router.use(authorizeRole(['PLATFORM', 'PLATFORM_VIEWER']));

// Campaigns
router.get('/campaigns', ec.getCampaigns);
router.get('/campaigns/:id', ec.getCampaignDetail);
router.post('/campaigns', blockViewOnly, ec.postCampaign);
router.post('/campaigns/:id/send', blockViewOnly, ec.postSendCampaign);
router.post('/campaigns/test', blockViewOnly, ec.postTestSend);
router.post('/campaigns/preview', ec.postPreview);

// Templates
router.get('/templates', ec.getTemplates);
router.post('/templates', blockViewOnly, ec.postTemplate);
router.put('/templates/:id', blockViewOnly, ec.putTemplate);
router.delete('/templates/:id', blockViewOnly, ec.deleteTemplate);

// Attachment library
router.get('/attachments', ec.getAttachments);
router.post('/attachments', blockViewOnly, ec.postAttachment);
router.delete('/attachments/:id', blockViewOnly, ec.deleteAttachment);

// POST /api/email/send
// Body: { to, toName, subject, html }
// Ad-hoc single-recipient send (legacy admin compose). The richer campaign
// surface (templates, mass send, scheduling) is added in later epics.
router.post('/send', blockViewOnly, async (req, res) => {
  const { to, toName, subject, html } = req.body;

  if (!to || !subject || !html) {
    return res.status(400).json({ error: 'Missing required fields: to, subject, html' });
  }

  // Wrap the composed body in the branded layout unless the caller already sent a full
  // document. This is what makes the legacy admin compose on-brand (gradient header,
  // body card, footer, hosted logo) instead of bare paragraphs.
  const finalHtml = /<html[\s>]/i.test(html)
    ? html
    : wrap({ body: html, footerVariant: 'TRANSACTIONAL' });

  if (await isSuppressed(to)) {
    return res.status(409).json({ error: 'This address is blocked, so nothing was sent. Unblock it under Email Delivery first.' });
  }

  const success = await sendEmail({
    to,
    toName: toName || '',
    subject,
    html: finalHtml,
    from: FROM_ADDRESSES.support,            // admin compose goes out as support@…
    replyTo: 'support@goodcircles.org',      // …so replies return to the support inbox
    meta: { type: 'INDIVIDUAL', triggerSource: 'ADMIN_COMPOSE', layoutVariant: 'TRANSACTIONAL' },
  });

  if (success) {
    res.json({ success: true });
  } else {
    res.status(500).json({ error: 'Failed to send email' });
  }
});

export default router;
