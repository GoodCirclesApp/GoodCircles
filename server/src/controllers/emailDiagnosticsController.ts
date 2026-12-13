import { Response } from 'express';
import { prisma } from '../lib/prisma';
import { AuthRequest } from '../middleware/authMiddleware';
import { logger } from '../utils/logger';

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
