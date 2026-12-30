import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { prisma } from '../lib/prisma';

/**
 * The waitlist early-access invite.
 *
 * Both the public FAQ and the signup confirmation email promise this email.
 * Until 21 December nothing could send it: `invitedAt` was a column no code
 * ever wrote, there was no template, and there was no trigger. So the whole
 * waitlist -> invite -> founding-status path existed only on its redemption
 * side.
 *
 * What matters here is who it writes to and who it must not: a member who has
 * already redeemed has an account and must not be invited again, a member
 * already invited must not be mailed twice by accident, and a send that the
 * provider rejected must leave that member eligible for the next run rather
 * than silently marked as done.
 */

const sendMock = vi.fn();
const expansionMock = vi.fn();
const alertMock = vi.fn();
vi.mock('../services/waitlistEmailService', async (importOriginal) => {
  const actual = await importOriginal<any>();
  return {
    ...actual,
    sendWaitlistInviteEmail: (...args: any[]) => sendMock(...args),
    sendWaitlistExpansionEmail: (...args: any[]) => expansionMock(...args),
    sendBriefingAlertEmail: (...args: any[]) => alertMock(...args),
  };
});

// Imported after the mock is registered so the controller picks up the stub.
const { sendInvites } = await import('../controllers/waitlistController');

const uniq = `inv-${Date.now()}`;
const ids: Record<string, string> = {};

const mkRes = () => {
  const r: any = {
    statusCode: 200,
    payload: null as any,
    status(c: number) { this.statusCode = c; return this; },
    json(p: any) { this.payload = p; return this; },
  };
  return r;
};

const run = async (body: any) => {
  const res = mkRes();
  await sendInvites({ body: { scope: 'MISSISSIPPI', ...body }, user: { id: 'staff', role: 'PLATFORM', email: 'staff@x.com' } } as any, res);
  return res;
};

async function mkEntry(key: string, over: Partial<any> = {}) {
  const e = await prisma.waitlistEntry.create({
    data: {
      email: `${uniq}-${key}@example.com`,
      role: 'NEIGHBOR',
      state: 'MS',
      inviteCode: `GC-${uniq}-${key}`.toUpperCase(),
      ...over,
    },
    select: { id: true },
  });
  ids[key] = e.id;
  return e.id;
}

beforeAll(async () => {
  process.env.APP_URL = 'https://app.goodcircles.org';
  await mkEntry('fresh');
  await mkEntry('invited', { invitedAt: new Date() });
  await mkEntry('redeemed', { redeemedAt: new Date() });
  await mkEntry('merchant', { role: 'MERCHANT' });
});

beforeEach(() => {
  sendMock.mockReset();
  sendMock.mockResolvedValue(true);
  expansionMock.mockReset();
  expansionMock.mockResolvedValue(true);
});

afterAll(async () => {
  await prisma.waitlistEntry.deleteMany({ where: { email: { contains: uniq } } });
});

const only = (res: any, key: string) => res.payload.results?.find((r: any) => r.id === ids[key]);

describe('waitlist invite send', () => {
  it('a dry run reports who it would write to and sends nothing', async () => {
    const res = await run({ dryRun: true, ids: [ids.fresh, ids.invited, ids.redeemed] });
    expect(res.statusCode).toBe(200);
    expect(res.payload.dryRun).toBe(true);
    expect(sendMock).not.toHaveBeenCalled();
    const emails = res.payload.recipients.map((r: any) => r.id);
    expect(emails).toContain(ids.fresh);
    // already invited and already redeemed are both out by default
    expect(emails).not.toContain(ids.invited);
    expect(emails).not.toContain(ids.redeemed);
  });

  it('a dry run does not stamp invitedAt', async () => {
    await run({ dryRun: true, ids: [ids.fresh] });
    const row = await prisma.waitlistEntry.findUnique({ where: { id: ids.fresh } });
    expect(row?.invitedAt).toBeNull();
  });

  it('sends to an uninvited member and stamps invitedAt', async () => {
    const res = await run({ ids: [ids.fresh] });
    expect(res.statusCode).toBe(200);
    expect(res.payload.sent).toBe(1);
    expect(res.payload.failed).toBe(0);
    expect(only(res, 'fresh').status).toBe('SENT');
    const row = await prisma.waitlistEntry.findUnique({ where: { id: ids.fresh } });
    expect(row?.invitedAt).not.toBeNull();
  });

  it('does not mail the same member twice', async () => {
    // `fresh` was stamped by the previous test, so it is now out of scope.
    const res = await run({ ids: [ids.fresh] });
    expect(res.payload.total).toBe(0);
    expect(sendMock).not.toHaveBeenCalled();
  });

  it('resend reaches an already-invited member on purpose', async () => {
    const res = await run({ ids: [ids.fresh], resend: true });
    expect(res.payload.sent).toBe(1);
    expect(sendMock).toHaveBeenCalledTimes(1);
  });

  it('never writes to someone who has already redeemed, even on a resend', async () => {
    const res = await run({ ids: [ids.redeemed], resend: true });
    expect(res.payload.total).toBe(0);
    expect(sendMock).not.toHaveBeenCalled();
  });

  it('a rejected send leaves the member eligible for the next run', async () => {
    sendMock.mockResolvedValue(false);
    const res = await run({ ids: [ids.merchant] });
    expect(res.payload.sent).toBe(0);
    expect(res.payload.failed).toBe(1);
    expect(only(res, 'merchant').status).toBe('FAILED');
    const row = await prisma.waitlistEntry.findUnique({ where: { id: ids.merchant } });
    expect(row?.invitedAt).toBeNull();
  });

  it('says a blocked address was not sent to, and keeps it on the list', async () => {
    const id = await mkEntry('blocked');
    const emailAddress = `${uniq}-blocked@example.com`;
    await prisma.emailSuppression.create({ data: { emailAddress, reason: 'HARD_BOUNCE' } });
    const dry = await run({ dryRun: true, ids: [id, ids.merchant] });
    expect(Object.fromEntries(dry.payload.recipients.map((r: any) => [r.id, r.blocked]))).toEqual({ [id]: true, [ids.merchant]: false });

    const res = await run({ ids: [id] });
    expect(res.payload).toMatchObject({ sent: 0, failed: 0, blocked: 1 });
    expect(res.payload.results[0].status).toBe('BLOCKED');
    expect(sendMock).not.toHaveBeenCalled();
    expect((await prisma.waitlistEntry.findUnique({ where: { id } }))?.invitedAt).toBeNull();

    await prisma.emailSuppression.delete({ where: { emailAddress } });
    expect((await run({ ids: [id] })).payload.sent).toBe(1);
  });

  it('one bad address does not stop the rest of the run', async () => {
    const good = await mkEntry('good');
    sendMock.mockImplementation((p: any) =>
      p.email.includes('-boom@') ? Promise.reject(new Error('bad address')) : Promise.resolve(true),
    );
    const boom = await mkEntry('boom');
    const res = await run({ ids: [good, boom] });
    expect(res.payload.sent).toBe(1);
    expect(res.payload.failed).toBe(1);
    expect((await prisma.waitlistEntry.findUnique({ where: { id: good } }))?.invitedAt).not.toBeNull();
    expect((await prisma.waitlistEntry.findUnique({ where: { id: boom } }))?.invitedAt).toBeNull();
  });

  it('filters by role', async () => {
    const res = await run({ dryRun: true, role: 'MERCHANT' });
    const roles = res.payload.recipients.map((r: any) => r.id);
    expect(roles).toContain(ids.merchant);
    expect(roles).not.toContain(ids.fresh);
  });

  it('refuses rather than sending a link to nowhere when APP_URL is unset', async () => {
    const saved = process.env.APP_URL;
    delete process.env.APP_URL;
    const res = await run({ ids: [ids.fresh], resend: true });
    expect(res.statusCode).toBe(503);
    expect(sendMock).not.toHaveBeenCalled();
    process.env.APP_URL = saved;
  });

  it('the invite carries the member’s own code and a link built from it', async () => {
    await run({ ids: [ids.fresh], resend: true });
    const arg = sendMock.mock.calls[0][0];
    expect(arg.inviteCode).toBe(`GC-${uniq}-FRESH`.toUpperCase());
    expect(arg.appUrl).toBe('https://app.goodcircles.org');
  });

  it('sends each person the message for their side of the state line, and only that one', async () => {
    const out = await mkEntry('alabama', { state: 'AL', zipCode: '35203' });
    const home = await mkEntry('jackson', { state: null, zipCode: '39201' });
    const all = [out, home];

    const a = await run({ scope: 'OUT_OF_STATE', ids: all });
    expect(a.payload.results.map((r: any) => r.id)).toEqual([out]);
    expect(sendMock).not.toHaveBeenCalled();
    expect(expansionMock.mock.calls[0][0].inviteCode).toBeUndefined();

    const b = await run({ scope: 'MISSISSIPPI', ids: all });
    expect(b.payload.results.map((r: any) => r.id)).toEqual([home]);
    expect(expansionMock).toHaveBeenCalledTimes(1);
  });

  it('emails nobody it cannot place, and never a CDFI or municipal contact', async () => {
    const all = [
      await mkEntry('nowhere', { state: null }),
      await mkEntry('conflict', { state: 'MS', zipCode: '10001' }),
      await mkEntry('city', { role: 'MUNICIPAL' }),
    ];
    for (const scope of ['MISSISSIPPI', 'OUT_OF_STATE']) {
      expect((await run({ scope, ids: all })).payload.total).toBe(0);
    }
    const dry = await run({ dryRun: true, ids: all });
    expect(dry.payload.unresolved.map((r: any) => r.id).sort()).toEqual([all[0], all[1]].sort());
    expect(dry.payload.counts.partners).toBe(1);
  });

  it('refuses a real send that does not say which side it is for', async () => {
    const res = await run({ scope: undefined, ids: [ids.fresh], resend: true });
    expect(res.statusCode).toBe(400);
    expect(sendMock).not.toHaveBeenCalled();
  });

  it('course enrollment works while the waitlist is closed, and stays out of the waitlist emails', async () => {
    const { enrollInCourse } = await import('../controllers/waitlistController');
    const email = `${uniq}-course@example.com`;
    const res = mkRes();
    await enrollInCourse({ body: { email: email.toUpperCase(), state: 'AL', orgName: 'First' } } as any, res);
    expect(res.payload).toEqual({ enrolled: true });
    await enrollInCourse({ body: { email, orgName: 'Overwrite attempt', ein: '12-3456789' } } as any, mkRes());
    const row = await prisma.waitlistEntry.findUnique({ where: { email } });
    expect(row).toMatchObject({ courseEnrolled: true, orgName: 'First', ein: '12-3456789' });
    // The clock in a test may be before the closing date, so pin it.
    await prisma.waitlistEntry.update({ where: { email }, data: { createdAt: new Date('2027-01-05') } });
    expect((await run({ scope: 'OUT_OF_STATE', ids: [row!.id] })).payload.total).toBe(0);
  });

  it('tells the admin once when a city or CDFI asks to meet, even if the alert fails', async () => {
    const { requestBriefing } = await import('../controllers/waitlistController');
    const email = `${uniq}-cdfi-ask@example.com`;
    const ask = async (body: any) => { const res = mkRes(); await requestBriefing({ body } as any, res); return res; };
    alertMock.mockReset();
    alertMock.mockRejectedValue(new Error('mail is down'));

    expect((await ask({ email, role: 'CDFI', orgName: 'Delta Fund' })).payload.requested).toBe(true);
    expect((await ask({ email, role: 'CDFI', orgName: 'Delta Fund' })).payload.requested).toBe(true);
    expect(alertMock).toHaveBeenCalledTimes(1);
    expect(alertMock.mock.calls[0][0]).toMatchObject({ email, role: 'CDFI', orgName: 'Delta Fund' });

    // Already on the list under another role: say so in the alert.
    await mkEntry('asks-later', { role: 'NONPROFIT' });
    await ask({ email: `${uniq}-asks-later@example.com`, role: 'MUNICIPAL' });
    expect(alertMock.mock.calls[1][0]).toMatchObject({ role: 'MUNICIPAL', listedAs: 'NONPROFIT' });
  });

  it('an admin decides where someone belongs, whatever is on record', async () => {
    const cityOnly = await mkEntry('cityonly', { state: null, city: 'Meridian' });
    const wrongState = await mkEntry('wrongstate', { state: 'AL' });
    const city = await mkEntry('partner', { role: 'MUNICIPAL' });
    const home = await mkEntry('home');
    const all = [cityOnly, wrongState, city, home];
    const dry = await run({ dryRun: true, ids: all });
    expect(dry.payload.unresolved).toMatchObject([{ id: cityOnly, city: 'Meridian' }]);

    // Everyone placed in Mississippi gets the invite; a partner still never does.
    const res = await run({ scope: 'MISSISSIPPI', ids: all, placed: [cityOnly, wrongState, city, home] });
    expect(res.payload.results.map((r: any) => r.id).sort()).toEqual([cityOnly, wrongState, home].sort());
    expect(res.payload.total).toBe(3);
    expect(expansionMock).not.toHaveBeenCalled();
    // And having had one, they cannot also be sent the other.
    expect((await run({ scope: 'OUT_OF_STATE', ids: all })).payload.total).toBe(0);
  });
});
