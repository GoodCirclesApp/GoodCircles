import { describe, it, expect, afterAll, vi } from 'vitest';
import { prisma } from '../lib/prisma';
import { makeUnsubToken, isSuppressed } from '../services/emailCampaignService';
import { getUnsubscribe, postUnsubscribe } from '../controllers/emailCampaignController';

/**
 * An unsubscribe that fails must not say it succeeded.
 *
 * applyUnsubscribe returns false when the write does not land. Both handlers
 * used to discard that boolean and answer as though it had worked: the page
 * rendered "You're unsubscribed. {email} will no longer receive marketing
 * email from Good Circles", and the RFC 8058 one-click POST returned a bare
 * 200. The person then keeps receiving mail, has no reason to try again, and
 * we hold no record of their request — which is the thing CAN-SPAM actually
 * requires us to honour. The one-click case is worse still, because Gmail and
 * Yahoo read that 200 as confirmation the opt-out was honoured, so a false 200
 * spends sender reputation with the providers deliverability depends on.
 *
 * These tests drive the real handlers, because what matters is the HTTP
 * outcome and the exact words on the page, not that some inner function was
 * called. The failure cases mock the Prisma write rather than the service, so
 * the real applyUnsubscribe → false → handler path is the one under test.
 */

const mkRes = () => {
  const r: any = {
    statusCode: 200,
    body: null as any,
    status(c: number) { this.statusCode = c; return this; },
    json(p: any) { this.body = p; return this; },
    send(p: any) { this.body = p; return this; },
  };
  return r;
};

const emails: string[] = [];
const freshEmail = () => {
  const e = `unsub-${Date.now()}-${Math.floor(Math.random() * 1e6)}@test.local`;
  emails.push(e);
  return e;
};

afterAll(async () => {
  await prisma.emailUnsubscribe.deleteMany({ where: { emailAddress: { in: emails } } }).catch(() => null);
});

describe('unsubscribe link (GET)', () => {
  it('records the opt-out and says so', async () => {
    const email = freshEmail();
    const req: any = { query: { token: makeUnsubToken(email) } };
    const res = mkRes();

    await getUnsubscribe(req, res);

    expect(res.statusCode).toBe(200);
    expect(String(res.body)).toContain("You're unsubscribed");

    const row = await prisma.emailUnsubscribe.findFirst({ where: { emailAddress: email, category: null } });
    expect(row).not.toBeNull();
  });

  it('does NOT claim success when the write fails', async () => {
    const email = freshEmail();
    const req: any = { query: { token: makeUnsubToken(email) } };
    const res = mkRes();

    const spy = vi.spyOn(prisma.emailUnsubscribe, 'create').mockRejectedValue(new Error('db down'));
    try {
      await getUnsubscribe(req, res);
    } finally {
      spy.mockRestore();
    }

    // The whole point: a failed write must not render the success sentence.
    expect(res.statusCode).toBe(500);
    expect(String(res.body)).not.toContain("You're unsubscribed");
    expect(String(res.body)).toContain('not been unsubscribed');

    // And nothing was recorded, so the claim would have been false.
    const row = await prisma.emailUnsubscribe.findFirst({ where: { emailAddress: email, category: null } });
    expect(row).toBeNull();
  });

  it('rejects a tampered or missing token without touching the database', async () => {
    const res = mkRes();
    await getUnsubscribe({ query: { token: 'not-a-real-token' } } as any, res);
    expect(res.statusCode).toBe(400);
    expect(String(res.body)).not.toContain("You're unsubscribed");
  });
});

describe('one-click unsubscribe (RFC 8058 POST)', () => {
  it('returns 200 only when the opt-out is actually recorded', async () => {
    const email = freshEmail();
    const res = mkRes();

    await postUnsubscribe({ query: { token: makeUnsubToken(email) }, body: {} } as any, res);

    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ ok: true });

    const row = await prisma.emailUnsubscribe.findFirst({ where: { emailAddress: email, category: null } });
    expect(row).not.toBeNull();
  });

  it('returns 500 when the write fails, so the provider retries instead of recording a false confirmation', async () => {
    const email = freshEmail();
    const res = mkRes();

    const spy = vi.spyOn(prisma.emailUnsubscribe, 'create').mockRejectedValue(new Error('db down'));
    try {
      await postUnsubscribe({ query: { token: makeUnsubToken(email) }, body: {} } as any, res);
    } finally {
      spy.mockRestore();
    }

    expect(res.statusCode).toBe(500);
    expect(res.body?.ok).not.toBe(true);
  });

  it('rejects a bad token with 400', async () => {
    const res = mkRes();
    await postUnsubscribe({ query: {}, body: { token: 'garbage' } } as any, res);
    expect(res.statusCode).toBe(400);
    expect(res.body?.ok).not.toBe(true);
  });
});

describe('the opt-out is actually honoured afterwards', () => {
  /**
   * The property that matters, and the one that was broken at both ends: a
   * person who unsubscribes must stop being eligible for mail. The write threw
   * on the null category, and the read (isSuppressed) threw on the same null
   * compound unique, so each half failed independently and silently. Asserting
   * the round trip is what stops either from regressing alone.
   */
  it('isSuppressed reports a globally unsubscribed address', async () => {
    const email = freshEmail();
    expect(await isSuppressed(email)).toBe(false);

    const res = mkRes();
    await getUnsubscribe({ query: { token: makeUnsubToken(email) } } as any, res);
    expect(res.statusCode).toBe(200);

    expect(await isSuppressed(email)).toBe(true);
  });

  it('matches regardless of the case or padding the address arrives in', async () => {
    const email = freshEmail();
    const res = mkRes();
    await getUnsubscribe({ query: { token: makeUnsubToken(`  ${email.toUpperCase()}  `) } } as any, res);
    expect(res.statusCode).toBe(200);

    // Written normalised, so the lowercase form a campaign sends to still matches.
    expect(await isSuppressed(email)).toBe(true);
  });
});
