import { Request, Response } from 'express';
import { AuthRequest } from '../middleware/authMiddleware';
import { prisma } from '../lib/prisma';
import { z } from 'zod';
import crypto from 'crypto';
import { waitlistAudience } from '../utils/waitlistAudience';
import { sendWaitlistConfirmEmail, sendWaitlistOverflowEmail, sendWaitlistInviteEmail, sendWaitlistExpansionEmail, sendBriefingAlertEmail } from '../services/waitlistEmailService';
import { isSuppressed } from '../services/emailCampaignService';
import { logger } from '../utils/logger';

// RETIRED 30 December 2026. This padded every displayed waitlist position and
// the public count by 2,847, so a member told they were 2,852nd was in fact
// 5th. Nothing live reads it now; it remains only inside the closed legacy
// submit path below. Do not reintroduce it -- a fabricated number is the one
// thing this platform cannot afford to be caught publishing.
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

/**
 * CLOSED 30 December 2026. The waitlist served its purpose: it is replaced by
 * live enrollment, which opens on 1 January.
 *
 * The handler below is left whole rather than deleted, because the stored
 * entries, their invite codes and the Meridian election records all still hang
 * off this table. Reopening is a matter of removing this one gate.
 *
 * Note this closes the PUBLIC waitlist form only. electionController still
 * creates entries when a Meridian resident votes, which is intended -- that is
 * how demand is recorded, and it has nothing to do with joining a queue.
 */
export const submitWaitlist = async (_req: Request, res: Response) => {
  return res.status(410).json({
    error: 'The waitlist is closed.',
    message: 'The waitlist has closed because enrollment is open. You can create an account directly.',
    closed: true,
    enrollUrl: (process.env.APP_URL ?? 'https://app.goodcircles.org').replace(/\/+$/, ''),
  });
};

export const submitWaitlistLegacy = async (req: Request, res: Response) => {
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
    return res.json({ count: cachedCount });
  }

  try {
    const count = await prisma.waitlistEntry.count();
    cachedCount = count;
    cacheExpiresAt = now + 60_000; // 60s cache
    return res.json({ count });
  } catch {
    return res.json({ count: 0 });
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
        // Not filtered by role: a partner who first joined as a neighbor keeps
        // that role, and filtering here silently hid their request for a meeting.
        requestBriefing: true,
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
    position:   entry.position,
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
    // Which side of the state line to write to. The launch covers the Meridian
    // corridor only, so a Mississippi member gets an invite and everyone else
    // gets an honest note instead of an account with nothing behind it.
    scope:       z.enum(['MISSISSIPPI', 'OUT_OF_STATE']).optional(),
    // People the admin placed by hand, who go with this scope whatever is on
    // record: many gave only a city, and a state or ZIP on file can be wrong.
    // It never applies to CDFI / municipal contacts, who join after a meeting.
    placed:      z.array(z.string()).optional(),
  });

  const parsed = schema.safeParse(req.body ?? {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid request.', detail: parsed.error.flatten() });
  }
  const { ids, role, resend, dryRun, launchLabel, scope, placed } = parsed.data;

  const appUrl = process.env.APP_URL;
  // Only the invite carries a link. The out-of-state notice deliberately has
  // none, so a missing APP_URL must not block it.
  if (!appUrl && scope !== 'OUT_OF_STATE') {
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
      select: { id: true, email: true, role: true, inviteCode: true, firstName: true, position: true, invitedAt: true, city: true, state: true, zipCode: true, utmSource: true, createdAt: true },
    });

    // See waitlistAudience: nobody is placed by guesswork, and CDFI / municipal
    // contacts are never sent a self-enroll link.
    const inAudience = (a: string) => entries.filter((e) => waitlistAudience(e) === a);
    const mississippi = inAudience('MISSISSIPPI');
    const outOfState  = inAudience('OUT_OF_STATE');
    const unknown     = inAudience('UNRESOLVED');
    const partners    = inAudience('PARTNER');

    const isPlaced = (e: { id: string }) => !!placed?.includes(e.id);
    const placedByHand = [...mississippi, ...outOfState, ...unknown].filter(isPlaced);

    const bucket =
      scope === 'MISSISSIPPI'  ? [...mississippi.filter((e) => !isPlaced(e)), ...placedByHand] :
      scope === 'OUT_OF_STATE' ? [...outOfState.filter((e) => !isPlaced(e)), ...placedByHand]  :
      entries;

    if (dryRun) {
      const shown = [...new Set([...unknown, ...bucket])];
      const checks = await Promise.all(shown.map((e) => isSuppressed(e.email)));
      const blocked = new Set(shown.filter((_, i) => checks[i]).map((e) => e.id));
      return res.json({
        dryRun: true,
        scope: scope ?? 'ALL',
        counts: {
          mississippi: mississippi.length,
          outOfState:  outOfState.length,
          unknown:     unknown.length,
          partners:    partners.length,
          willSend:    scope ? bucket.length : entries.length,
        },
        // Surfaced so nobody is silently skipped: these need a state or ZIP
        // filled in before they can be written to either way.
        unresolved: unknown.map((e) => ({
          id: e.id, position: e.position, email: e.email, role: e.role,
          city: e.city, state: e.state, zipCode: e.zipCode, blocked: blocked.has(e.id),
        })),
        recipients: bucket.map((e) => ({
          id: e.id, position: e.position, email: e.email, role: e.role,
          city: e.city, state: e.state, zipCode: e.zipCode,
          alreadyInvited: e.invitedAt !== null, blocked: blocked.has(e.id),
        })),
      });
    }

    if (!scope) {
      return res.status(400).json({
        error: 'Pick who this run is for: scope must be MISSISSIPPI or OUT_OF_STATE.',
        counts: { mississippi: mississippi.length, outOfState: outOfState.length, unknown: unknown.length },
      });
    }

    const results: { id: string; email: string; status: 'SENT' | 'FAILED' | 'BLOCKED'; error?: string }[] = [];

    for (const entry of bucket) {
      try {
        // sendEmail skips a blocked address yet reports success, which once had
        // a nonprofit counted as invited when nothing was sent. Leave them
        // unstamped so they come back on the list when the block is cleared.
        if (await isSuppressed(entry.email)) {
          results.push({ id: entry.id, email: entry.email, status: 'BLOCKED', error: 'This address is blocked, so nothing was sent. See Email Delivery.' });
          continue;
        }
        // An out-of-state member gets no invite code and no signup link: the
        // marketplace has nothing in their state yet, and handing them a live
        // account would be the dishonest version of this message.
        const ok = scope === 'OUT_OF_STATE'
          ? await sendWaitlistExpansionEmail({
              email: entry.email,
              role: entry.role,
              firstName: entry.firstName ?? undefined,
              stateLabel: entry.state?.trim() || undefined,
            })
          : await sendWaitlistInviteEmail({
              email: entry.email,
              role: entry.role,
              inviteCode: entry.inviteCode,
              firstName: entry.firstName ?? undefined,
              // Non-null is safe: the guard above returns 503 when APP_URL is
              // unset for any scope other than OUT_OF_STATE, and that scope is
              // handled by the other branch.
              appUrl: appUrl!,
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
    const blocked = results.filter((r) => r.status === 'BLOCKED').length;
    const failed = results.length - sent - blocked;
    logger.info('[Waitlist] invite run finished', { requestId: (req as any).id, actor: req.user?.id, scope, sent, failed, blocked, resend: !!resend });

    return res.json({
      scope,
      total: bucket.length,
      sent,
      failed,
      blocked,
      skippedUnresolved: unknown.filter((e) => !isPlaced(e)).length,
      results,
    });
  } catch (err: any) {
    logger.error('[Waitlist] invite run failed', { requestId: (req as any).id, detail: err?.stack ?? String(err?.message ?? err) });
    return res.status(500).json({ error: 'The invite run could not be completed.' });
  }
};

/**
 * POST /api/waitlist/briefing-request   (public)
 *
 * CDFI and municipal partners are not self-serve. They are activated by an
 * admin after a meeting, so this records a request to meet -- it is not a
 * queue position and it issues no invite code. The admin picks these up in
 * the briefings panel.
 *
 * It writes a WaitlistEntry because that is where the briefing workflow lives
 * (requestBriefing / briefingStatus / briefingNotes). Closing the public
 * waitlist closed the queue, not this: a partner asking for a conversation is
 * not somebody joining a line.
 */
export const requestBriefing = async (req: Request, res: Response) => {
  const schema = z.object({
    email:        z.string().email(),
    role:         z.enum(['CDFI', 'MUNICIPAL']),
    orgName:      z.string().max(160).optional(),
    businessName: z.string().max(160).optional(),
    city:         z.string().max(80).optional(),
    state:        z.string().max(40).optional(),
    firstName:    z.string().max(80).optional(),
    // CDFI
    cdfiCertNumber: z.string().max(60).optional(),
    lendingRegions: z.array(z.string().max(60)).max(20).optional(),
    // MUNICIPAL
    jurisdiction:      z.string().max(120).optional(),
    decisionMakerRole: z.string().max(120).optional(),
    interestArea:      z.string().max(200).optional(),
  });

  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid request', details: parsed.error.flatten() });
  }
  const d = parsed.data;

  // Nobody watches the briefings panel all day, so tell the admin by email. The
  // request is already saved by then: a failed alert is logged, never returned.
  const alertAdmin = (listedAs?: string) => {
    void sendBriefingAlertEmail({ ...d, listedAs })
      .then((ok) => { if (!ok) logger.error('[Waitlist] briefing alert was not sent', { role: d.role }); })
      .catch((err) => logger.error('[Waitlist] briefing alert failed', { role: d.role, detail: err?.message }));
  };

  try {
    const existing = await prisma.waitlistEntry.findUnique({ where: { email: d.email } });

    if (existing) {
      // Asking twice is not an error, and must not reset a briefing an admin
      // has already scheduled or completed.
      await prisma.waitlistEntry.update({
        where: { email: d.email },
        data: {
          requestBriefing: true,
          ...(existing.briefingStatus ? {} : { briefingStatus: null }),
          orgName:      d.orgName      ?? existing.orgName,
          businessName: d.businessName ?? existing.businessName,
          city:         d.city         ?? existing.city,
          state:        d.state        ?? existing.state,
          firstName:    d.firstName    ?? existing.firstName,
          cdfiCertNumber:    d.cdfiCertNumber    ?? existing.cdfiCertNumber,
          lendingRegions:    d.lendingRegions    ?? undefined,
          jurisdiction:      d.jurisdiction      ?? existing.jurisdiction,
          decisionMakerRole: d.decisionMakerRole ?? existing.decisionMakerRole,
          interestArea:      d.interestArea      ?? existing.interestArea,
        },
      });
      // Once per request, not once per click of the button.
      if (!existing.requestBriefing) alertAdmin(existing.role);
      return res.json({ requested: true, alreadyRequested: true });
    }

    await prisma.waitlistEntry.create({
      data: {
        email:           d.email,
        role:            d.role,
        inviteCode:      generateInviteCode(d.role),
        requestBriefing: true,
        orgName:         d.orgName,
        businessName:    d.businessName,
        city:            d.city,
        state:           d.state,
        firstName:       d.firstName,
        cdfiCertNumber:    d.cdfiCertNumber,
        lendingRegions:    d.lendingRegions ?? [],
        jurisdiction:      d.jurisdiction,
        decisionMakerRole: d.decisionMakerRole,
        interestArea:      d.interestArea,
      },
    });

    alertAdmin();
    return res.json({ requested: true, alreadyRequested: false });
  } catch (err: any) {
    logger.error('[Waitlist] briefing request failed', { detail: err?.message });
    return res.status(500).json({ error: 'The request could not be recorded.' });
  }
};

/**
 * POST /api/waitlist/interest   (public)
 *
 * For people outside the launch area. They cannot be enrolled -- the model
 * needs local businesses and local nonprofits, and we do not have them in
 * their state yet -- so this records where the demand is instead of handing
 * somebody an account with an empty storefront behind it.
 *
 * Writes to WaitlistOverflow, which is the interest list, not the queue.
 */
export const recordInterest = async (req: Request, res: Response) => {
  const schema = z.object({
    email: z.string().email(),
    role:  z.string().max(24).optional(),
    city:  z.string().max(80).optional(),
    state: z.string().max(40).optional(),
  });

  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid request', details: parsed.error.flatten() });
  }
  const d = parsed.data;

  try {
    await prisma.waitlistOverflow.upsert({
      where:  { email: d.email },
      update: { city: d.city, state: d.state },
      create: { email: d.email, role: d.role ?? 'NEIGHBOR', city: d.city, state: d.state },
    });
    return res.json({ recorded: true });
  } catch (err: any) {
    logger.error('[Waitlist] interest capture failed', { detail: err?.message });
    return res.status(500).json({ error: 'The request could not be recorded.' });
  }
};

/**
 * POST /api/waitlist/course   (public)
 *
 * The free "Launch & Grow Your Nonprofit" course and its certificate. It used
 * to post to the waitlist form, so closing the waitlist closed the course too.
 * Enrollments live on this table because the course email segment reads
 * `courseEnrolled` from it; it is not a place in a queue, and those people are
 * left out of the waitlist emails (see waitlistAudience).
 */
export const enrollInCourse = async (req: Request, res: Response) => {
  const parsed = z.object({
    email:       z.string().trim().toLowerCase().email(),
    orgName:     z.string().trim().max(160).optional(),
    state:       z.string().trim().max(40).optional(),
    intentLevel: z.string().trim().max(24).optional(),
    ein:         z.string().trim().regex(/^\d{2}-?\d{7}$/).optional(),
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Please check your details and try again.' });
  const d = parsed.data;

  try {
    const existing = await prisma.waitlistEntry.findUnique({ where: { email: d.email } });
    if (existing) {
      // Anyone can type any address here, so this only fills blanks.
      await prisma.waitlistEntry.update({
        where: { id: existing.id },
        data: {
          courseEnrolled: true,
          orgName:     existing.orgName     ?? d.orgName,
          state:       existing.state       ?? d.state,
          intentLevel: existing.intentLevel ?? d.intentLevel,
          ein:         existing.ein         ?? d.ein,
        },
      });
    } else {
      await prisma.waitlistEntry.create({
        data: { ...d, role: 'NONPROFIT', inviteCode: generateInviteCode('NONPROFIT'), courseEnrolled: true, utmSource: 'launch-course' },
      });
    }
    // Same answer either way, so the form cannot be used to test who is on file.
    return res.json({ enrolled: true });
  } catch (err: any) {
    logger.error('[Waitlist] course enrollment failed', { detail: err?.message });
    return res.status(500).json({ error: 'We could not enroll you just now. Please try again.' });
  }
};
