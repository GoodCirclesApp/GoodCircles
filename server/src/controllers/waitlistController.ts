import { Request, Response } from 'express';
import { AuthRequest } from '../middleware/authMiddleware';
import { prisma } from '../lib/prisma';
import { z } from 'zod';
import crypto from 'crypto';
import { sendWaitlistConfirmEmail, sendWaitlistOverflowEmail, sendWaitlistInviteEmail } from '../services/waitlistEmailService';
import { logger } from '../utils/logger';

const COUNT_FLOOR  = 2847;
const WAITLIST_CAP = parseInt(process.env.WAITLIST_CAP ?? '10000', 10);

let cachedCount: number | null = null;
let cacheExpiresAt = 0;

function generateInviteCode(role: string): string {
  const prefix = role.substring(0, 1).toUpperCase() === 'M' && role === 'MUNICIPAL'
    ? 'MUN'
    : role.substring(0, 3).toUpperCase();
  const suffix = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `GC-${prefix}-${suffix}`;
}

function hashIp(ip: string): string {
  return crypto.createHash('sha256').update(ip + 'gc-salt').digest('hex').substring(0, 16);
}

const BaseSchema = z.object({
  email:      z.string().email(),
  role:       z.enum(['NEIGHBOR', 'MERCHANT', 'NONPROFIT', 'CDFI', 'MUNICIPAL']),
  zipCode:    z.string().optional(),
  city:       z.string().optional(),
  state:      z.string().optional(),
  referrer:   z.string().optional(),
  utmSource:  z.string().optional(),
  utmCampaign: z.string().optional(),

  // NEIGHBOR
  preferredCauseHint: z.string().optional(),

  // MERCHANT
  businessName: z.string().optional(),
  website:      z.string().optional(),
  category:     z.string().optional(),

  // NONPROFIT
  orgName: z.string().optional(),
  ein:     z.string().optional(),

  // Launch-course funnel
  intentLevel:    z.string().optional(),
  courseEnrolled: z.boolean().optional(),

  // CDFI
  cdfiCertNumber: z.string().optional(),
  lendingRegions: z.array(z.string()).optional(),

  // MUNICIPAL
  jurisdiction:      z.string().optional(),
  decisionMakerRole: z.string().optional(),
  interestArea:      z.string().optional(),
  requestBriefing:   z.boolean().optional(),
});

export const submitWaitlist = async (req: Request, res: Response) => {
  const parsed = BaseSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid request', details: parsed.error.flatten() });
  }

  const data = parsed.data;
  const ip   = (req.ip ?? req.socket.remoteAddress ?? '').replace('::ffff:', '');

  // Check for duplicate email
  const existing = await prisma.waitlistEntry.findUnique({ where: { email: data.email } });
  if (existing) {
    return res.json({ position: existing.position + COUNT_FLOOR, inviteCode: existing.inviteCode, alreadyRegistered: true });
  }

  // Check cap — route to overflow if full
  const currentCount = await prisma.waitlistEntry.count();
  if (currentCount >= WAITLIST_CAP) {
    // Add to overflow (idempotent — ignore duplicate email)
    try {
      await prisma.waitlistOverflow.upsert({
        where:  { email: data.email },
        update: {},
        create: { email: data.email, role: data.role },
      });
      sendWaitlistOverflowEmail({ email: data.email, role: data.role })
        .catch(err => console.error('[Waitlist] Overflow email error:', err));
    } catch {
      // Silently swallow — overflow capture is best-effort
    }
    return res.json({ overflow: true });
  }

  const inviteCode = generateInviteCode(data.role);

  let entry;
  try {
    entry = await prisma.waitlistEntry.create({
      data: {
        email:             data.email,
        role:              data.role,
        inviteCode,
        zipCode:           data.zipCode,
        city:              data.city,
        state:             data.state,
        referrer:          data.referrer,
        utmSource:         data.utmSource,
        utmCampaign:       data.utmCampaign,
        ipHash:            ip ? hashIp(ip) : undefined,
        preferredCauseHint: data.preferredCauseHint,
        businessName:      data.businessName,
        website:           data.website,
        category:          data.category,
        orgName:           data.orgName,
        ein:               data.ein,
        intentLevel:       data.intentLevel,
        courseEnrolled:    data.courseEnrolled ?? false,
        cdfiCertNumber:    data.cdfiCertNumber,
        lendingRegions:    data.lendingRegions ?? [],
        jurisdiction:      data.jurisdiction,
        decisionMakerRole: data.decisionMakerRole,
        interestArea:      data.interestArea,
        requestBriefing:   data.requestBriefing ?? false,
      },
    });
  } catch (err: any) {
    // Race condition on unique email — return existing entry
    if (err.code === 'P2002') {
      const dup = await prisma.waitlistEntry.findUnique({ where: { email: data.email } });
      if (dup) return res.json({ position: dup.position + COUNT_FLOOR, inviteCode: dup.inviteCode, alreadyRegistered: true });
    }
    console.error('[Waitlist] Create error:', err.message);
    return res.status(500).json({ error: 'Failed to save your spot. Please try again.' });
  }

  // Invalidate count cache
  cachedCount = null;

  const displayPosition = entry.position + COUNT_FLOOR;

  // Send confirmation email (non-blocking)
  sendWaitlistConfirmEmail({
    email:      entry.email,
    role:       entry.role,
    position:   displayPosition,
    inviteCode: entry.inviteCode,
  }).catch(err => console.error('[Waitlist] Email error:', err));

  return res.json({ position: displayPosition, inviteCode: entry.inviteCode, overflow: false });
};

export const getCount = async (_req: Request, res: Response) => {
  const now = Date.now();
  if (cachedCount !== null && now < cacheExpiresAt) {
    return res.json({ count: Math.max(cachedCount, COUNT_FLOOR) });
  }

  try {
    const count = await prisma.waitlistEntry.count();
    cachedCount = count;
    cacheExpiresAt = now + 60_000; // 60s cache
    return res.json({ count: Math.max(count, COUNT_FLOOR) });
  } catch {
    return res.json({ count: COUNT_FLOOR });
  }
};

export const listForAdmin = async (req: Request, res: Response) => {
  const { role, page = '1', limit = '50', csv } = req.query as Record<string, string>;

  const where = role ? { role } : {};
  const skip  = (parseInt(page) - 1) * parseInt(limit);

  const [entries, total] = await Promise.all([
    prisma.waitlistEntry.findMany({
      where,
      orderBy: { position: 'asc' },
      skip,
      take: parseInt(limit),
    }),
    prisma.waitlistEntry.count({ where }),
  ]);

  if (csv === 'true') {
    const headers = 'position,role,email,inviteCode,businessName,orgName,city,state,zipCode,intentLevel,courseEnrolled,requestBriefing,createdAt';
    const rows = entries.map(e =>
      [e.position, e.role, e.email, e.inviteCode, e.businessName ?? '', e.orgName ?? '',
       e.city ?? '', e.state ?? '', e.zipCode ?? '', e.intentLevel ?? '', e.courseEnrolled, e.requestBriefing, e.createdAt.toISOString()]
        .map(v => `"${String(v).replace(/"/g, '""')}"`)
        .join(',')
    );
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', 'attachment; filename="waitlist.csv"');
    return res.send([headers, ...rows].join('\n'));
  }

  return res.json({ entries, total, page: parseInt(page), limit: parseInt(limit) });
};

export const listOverflow = async (req: Request, res: Response) => {
  const entries = await prisma.waitlistOverflow.findMany({ orderBy: { createdAt: 'asc' } });
  const { csv } = req.query as Record<string, string>;
  if (csv === 'true') {
    const headers = 'email,role,createdAt';
    const rows = entries.map(e =>
      [e.email, e.role, e.createdAt.toISOString()]
        .map(v => `"${String(v).replace(/"/g, '""')}"`)
        .join(',')
    );
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', 'attachment; filename="waitlist-overflow.csv"');
    return res.send([headers, ...rows].join('\n'));
  }
  return res.json({ entries, total: entries.length, cap: WAITLIST_CAP });
};

export const listBriefings = async (req: Request, res: Response) => {
  try {
    const entries = await prisma.waitlistEntry.findMany({
      where: {
        requestBriefing: true,
        role: { in: ['CDFI', 'MUNICIPAL'] },
        // Include null (new entries) and anything not dismissed
        OR: [
          { briefingStatus: null },
          { briefingStatus: { not: 'dismissed' } },
        ],
      },
      orderBy: { createdAt: 'asc' },
    });
    return res.json({ entries });
  } catch (err: any) {
    console.error('[Briefings] listBriefings error:', err.message);
    return res.status(500).json({ error: 'Failed to fetch briefings.' });
  }
};

export const updateBriefing = async (req: Request, res: Response) => {
  try {
    const { id } = req.params as { id: string };
    const { status, notes } = req.body as { status?: string; notes?: string };

    const allowed = ['scheduled', 'completed', '', null];
    if (status !== undefined && !allowed.includes(status)) {
      return res.status(400).json({ error: 'Invalid status' });
    }

    const entry = await prisma.waitlistEntry.update({
      where: { id },
      data: {
        // Empty string means "reset to pending" — store as null
        ...(status !== undefined ? { briefingStatus: status === '' ? null : status } : {}),
        ...(notes  !== undefined ? { briefingNotes: notes } : {}),
      },
    });
    return res.json({ entry });
  } catch (err: any) {
    console.error('[Briefings] updateBriefing error:', err.message);
    return res.status(500).json({ error: 'Failed to update briefing.' });
  }
};

export const deleteBriefing = async (req: Request, res: Response) => {
  try {
    const { id } = req.params as { id: string };
    await prisma.waitlistEntry.update({
      where: { id },
      data:  { briefingStatus: 'dismissed' },
    });
    return res.json({ ok: true });
  } catch (err: any) {
    console.error('[Briefings] deleteBriefing error:', err.message);
    return res.status(500).json({ error: 'Failed to dismiss briefing.' });
  }
};

export const resendConfirmEmail = async (req: Request, res: Response) => {
  const { email } = req.body as { email?: string };
  if (!email) return res.status(400).json({ error: 'email required' });

  const entry = await prisma.waitlistEntry.findUnique({ where: { email } });
  if (!entry) return res.status(404).json({ error: 'Email not found on waitlist' });

  const sent = await sendWaitlistConfirmEmail({
    email:      entry.email,
    role:       entry.role,
    position:   entry.position + COUNT_FLOOR,
    inviteCode: entry.inviteCode,
  });

  return res.json({ sent });
};

export const lookupInviteCode = async (req: Request, res: Response) => {
  const { code } = req.params as { code: string };
  if (!code) return res.status(400).json({ valid: false });

  const entry = await prisma.waitlistEntry.findUnique({ where: { inviteCode: code } });
  if (!entry) return res.status(404).json({ valid: false, reason: 'not_found' });
  if (entry.redeemedAt) return res.status(409).json({ valid: false, reason: 'already_used' });

  return res.json({
    valid:  true,
    role:   entry.role,
    email:  entry.email,
  });
};


/**
 * Send the early-access invite to waitlist members.
 *
 * The FAQ and the signup confirmation both promise this email. Nothing could
 * send it before: invitedAt was never written, there was no template and no
 * trigger, so the entire waitlist -> invite -> founding-status path existed
 * only on its redemption side.
 *
 * Deliberately NOT automatic. It goes out once, close to launch, to a small
 * list, and a send that fires itself is the kind that goes out twice or goes
 * out early. Staff trigger it.
 *
 * Defaults are the safe ones:
 *   - skips anyone who has already redeemed their code (they have an account)
 *   - skips anyone already invited, unless resend is true
 *   - dryRun returns exactly who WOULD be written to, and sends nothing
 *
 * invitedAt is stamped only after the send succeeds, so a provider outage
 * leaves those members eligible for the next run rather than silently skipped.
 */
export const sendInvites = async (req: AuthRequest, res: Response) => {
  const schema = z.object({
    ids:         z.array(z.string()).optional(),
    role:        z.string().optional(),
    resend:      z.boolean().optional(),
    dryRun:      z.boolean().optional(),
    launchLabel: z.string().max(60).optional(),
  });

  const parsed = schema.safeParse(req.body ?? {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid request.', detail: parsed.error.flatten() });
  }
  const { ids, role, resend, dryRun, launchLabel } = parsed.data;

  const appUrl = process.env.APP_URL;
  if (!appUrl) {
    // The whole point of the email is the link. Refuse rather than send 23
    // people an invite pointing at nowhere.
    return res.status(503).json({ error: 'APP_URL is not set, so the invite link cannot be built. Nothing was sent.' });
  }

  try {
    const where: any = { redeemedAt: null };
    if (!resend) where.invitedAt = null;
    if (role) where.role = role;
    if (ids?.length) where.id = { in: ids };

    const entries = await prisma.waitlistEntry.findMany({
      where,
      orderBy: { position: 'asc' },
      select: { id: true, email: true, role: true, inviteCode: true, firstName: true, position: true, invitedAt: true },
    });

    if (dryRun) {
      return res.json({
        dryRun: true,
        total: entries.length,
        recipients: entries.map((e) => ({
          id: e.id, position: e.position, email: e.email, role: e.role,
          alreadyInvited: e.invitedAt !== null,
        })),
      });
    }

    const results: { id: string; email: string; status: 'SENT' | 'FAILED'; error?: string }[] = [];

    for (const entry of entries) {
      try {
        const ok = await sendWaitlistInviteEmail({
          email: entry.email,
          role: entry.role,
          inviteCode: entry.inviteCode,
          firstName: entry.firstName ?? undefined,
          appUrl,
          launchLabel,
        });
        if (ok) {
          await prisma.waitlistEntry.update({ where: { id: entry.id }, data: { invitedAt: new Date() } });
          results.push({ id: entry.id, email: entry.email, status: 'SENT' });
        } else {
          results.push({ id: entry.id, email: entry.email, status: 'FAILED', error: 'The mail provider rejected it.' });
        }
      } catch (err: any) {
        // One bad address must not stop the other twenty-two.
        results.push({ id: entry.id, email: entry.email, status: 'FAILED', error: err?.message ?? 'Unknown error' });
      }
    }

    const sent   = results.filter((r) => r.status === 'SENT').length;
    const failed = results.length - sent;
    logger.info('[Waitlist] invite run finished', { requestId: (req as any).id, actor: req.user?.id, sent, failed, resend: !!resend });

    return res.json({ total: entries.length, sent, failed, results });
  } catch (err: any) {
    logger.error('[Waitlist] invite run failed', { requestId: (req as any).id, detail: err?.stack ?? String(err?.message ?? err) });
    return res.status(500).json({ error: 'The invite run could not be completed.' });
  }
};
