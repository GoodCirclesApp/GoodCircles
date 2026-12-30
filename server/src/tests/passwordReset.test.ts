import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import { prisma } from '../lib/prisma';
import { generateTokens } from '../utils/tokenUtils';
import { refresh } from '../controllers/authController';
import { forgotPassword, resetPassword, validateResetToken } from '../controllers/passwordResetController';
import { requestReset, checkToken, consumeReset } from '../services/passwordResetService';

/**
 * Self-service password reset.
 *
 * What this replaced: a "Forgot Key?" link that posted to an authenticated
 * email endpoint without a token, took the 401, swallowed it, and told the
 * member "Recovery instructions sent — check your inbox." No mail was ever sent
 * for anyone, so these tests care as much about the honesty of the responses as
 * about the token mechanics.
 *
 * The handlers are driven directly rather than through a mocked service,
 * because what matters is the HTTP outcome a locked-out member actually gets.
 */

const uniq = `pwreset-${Date.now()}`;
const EMAIL = `${uniq}@test.local`;
const ORIGINAL = 'original-password-value';
let userId: string;

const mkRes = () => {
  const r: any = {
    statusCode: 200,
    payload: null,
    status(c: number) { this.statusCode = c; return this; },
    cookies: {} as Record<string, any>,
    cookie(n: string, v: string, o: any) { this.cookies[n] = { value: v, ...o }; return this; },
    clearCookie(n: string) { delete this.cookies[n]; return this; },
    json(p: any) { this.payload = p; return this; },
  };
  return r;
};

/** Reads the raw token back out by matching its hash, as the email link would carry it. */
async function freshToken(): Promise<string> {
  const raw = crypto.randomBytes(32).toString('hex');
  await prisma.passwordResetToken.create({
    data: {
      userId,
      tokenHash: crypto.createHash('sha256').update(raw).digest('hex'),
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    },
  });
  return raw;
}

beforeAll(async () => {
  const user = await prisma.user.create({
    data: {
      email: EMAIL,
      passwordHash: await bcrypt.hash(ORIGINAL, 12),
      role: 'NEIGHBOR',
      firstName: 'Test',
      updatedAt: new Date(),
    },
  });
  userId = user.id;
});

afterAll(async () => {
  await prisma.passwordResetToken.deleteMany({ where: { userId } }).catch(() => null);
  await prisma.user.delete({ where: { id: userId } }).catch(() => null);
});

describe('the request endpoint reveals nothing about who has an account', () => {
  it('answers the same for a registered address and an unknown one', async () => {
    const a = mkRes();
    await forgotPassword({ body: { email: EMAIL } } as any, a);

    const b = mkRes();
    await forgotPassword({ body: { email: `nobody-${uniq}@test.local` } } as any, b);

    expect(a.statusCode).toBe(200);
    expect(b.statusCode).toBe(200);
    // Byte-identical, so nothing about the response can be used to enumerate.
    expect(JSON.stringify(a.payload)).toBe(JSON.stringify(b.payload));
  });

  it('creates no token for an address with no account', async () => {
    await requestReset(`also-nobody-${uniq}@test.local`);
    const count = await prisma.passwordResetToken.count({
      where: { user: { email: `also-nobody-${uniq}@test.local` } },
    });
    expect(count).toBe(0);
  });

  it('rejects a malformed address, which leaks nothing and saves a silent wait', async () => {
    const res = mkRes();
    await forgotPassword({ body: { email: 'not-an-address' } } as any, res);
    expect(res.statusCode).toBe(400);
    expect(res.payload.error).toMatch(/valid email/i);
  });

  it('stays neutral when the internals throw', async () => {
    const spy = vi.spyOn(prisma.user, 'findUnique').mockRejectedValueOnce(new Error('db down'));
    const res = mkRes();
    await forgotPassword({ body: { email: EMAIL } } as any, res);
    spy.mockRestore();
    expect(res.statusCode).toBe(200);
    expect(res.payload.ok).toBe(true);
  });
});

describe('the raw token is never stored', () => {
  it('stores only a SHA-256 hash, so a table dump yields nothing redeemable', async () => {
    const raw = await freshToken();
    const row = await prisma.passwordResetToken.findUnique({
      where: { tokenHash: crypto.createHash('sha256').update(raw).digest('hex') },
      select: { tokenHash: true },
    });
    expect(row).not.toBeNull();
    expect(row!.tokenHash).not.toBe(raw);
    expect(row!.tokenHash).toHaveLength(64);

    // The raw value appears nowhere in the table.
    const all = await prisma.passwordResetToken.findMany({ where: { userId } });
    expect(all.some((t) => t.tokenHash === raw)).toBe(false);
  });
});

describe('a link is refused once it is spent, expired or unknown', () => {
  it('refuses a token that was never issued', async () => {
    expect(await checkToken('made-up-token')).toEqual({ ok: false, reason: 'INVALID' });
  });

  it('refuses an expired token', async () => {
    const raw = crypto.randomBytes(32).toString('hex');
    await prisma.passwordResetToken.create({
      data: {
        userId,
        tokenHash: crypto.createHash('sha256').update(raw).digest('hex'),
        expiresAt: new Date(Date.now() - 1000),
      },
    });
    expect(await checkToken(raw)).toEqual({ ok: false, reason: 'EXPIRED' });
    const res = mkRes();
    await resetPassword({ body: { token: raw, password: 'a-brand-new-password' } } as any, res);
    expect(res.statusCode).toBe(400);
    expect(res.payload.reason).toBe('EXPIRED');
  });

  it('refuses a second use of the same link', async () => {
    const raw = await freshToken();
    const first = await consumeReset(raw, 'first-replacement-password');
    expect(first).toEqual({ ok: true });

    const second = await consumeReset(raw, 'second-replacement-password');
    expect(second).toEqual({ ok: false, reason: 'USED' });

    // And the second attempt changed nothing.
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { passwordHash: true } });
    expect(await bcrypt.compare('first-replacement-password', user!.passwordHash)).toBe(true);
    expect(await bcrypt.compare('second-replacement-password', user!.passwordHash)).toBe(false);
  });

  it('kills every other outstanding link when one is spent', async () => {
    const a = await freshToken();
    const b = await freshToken();
    expect(await consumeReset(a, 'password-after-two-links')).toEqual({ ok: true });
    // b was issued before a was spent and must not survive it.
    expect(await checkToken(b)).toEqual({ ok: false, reason: 'USED' });
  });

  it('validates a live link without spending it', async () => {
    const raw = await freshToken();
    const res = mkRes();
    await validateResetToken({ query: { token: raw } } as any, res);
    expect(res.statusCode).toBe(200);
    expect(res.payload.ok).toBe(true);
    // Still usable afterwards — checking is not spending.
    expect(await checkToken(raw)).toEqual({ ok: true });
  });
});

describe('the new password actually takes effect', () => {
  it('sets the password and refuses reusing the current one', async () => {
    const raw = await freshToken();
    const chosen = 'a-genuinely-different-password';
    expect(await consumeReset(raw, chosen)).toEqual({ ok: true });

    const user = await prisma.user.findUnique({ where: { id: userId }, select: { passwordHash: true } });
    expect(await bcrypt.compare(chosen, user!.passwordHash)).toBe(true);

    const again = await freshToken();
    expect(await consumeReset(again, chosen)).toEqual({ ok: false, reason: 'SAME_PASSWORD' });
  });

  it('requires at least ten characters', async () => {
    const raw = await freshToken();
    const res = mkRes();
    await resetPassword({ body: { token: raw, password: 'short' } } as any, res);
    expect(res.statusCode).toBe(400);
    expect(res.payload.error).toMatch(/10 characters/);
    // Rejected before the token was touched.
    expect(await checkToken(raw)).toEqual({ ok: true });
  });

  it('says the password was NOT changed when the write fails', async () => {
    const raw = await freshToken();
    const spy = vi.spyOn(prisma, '$transaction').mockRejectedValueOnce(new Error('write failed'));
    const res = mkRes();
    await resetPassword({ body: { token: raw, password: 'another-valid-password' } } as any, res);
    spy.mockRestore();
    expect(res.statusCode).toBe(500);
    expect(res.payload.error).toMatch(/NOT been changed/);
    // The token survives, so the member can retry rather than being stranded.
    expect(await checkToken(raw)).toEqual({ ok: true });
  });
});

describe('completing a reset signs out every other device', () => {
  it('rejects a refresh token minted before the reset', async () => {
    const { refreshToken } = generateTokens({ id: userId, role: 'NEIGHBOR' });

    // A session opened before the reset refreshes normally beforehand.
    const before = mkRes();
    await refresh({ body: {}, headers: { cookie: `gc_refresh=${refreshToken}` } } as any, before);
    expect(before.statusCode).toBe(200);

    const raw = await freshToken();
    // One second ahead, because refresh allows a second of clock skew.
    await new Promise((r) => setTimeout(r, 1100));
    expect(await consumeReset(raw, 'password-that-evicts-sessions')).toEqual({ ok: true });

    const after = mkRes();
    await refresh({ body: {}, headers: { cookie: `gc_refresh=${refreshToken}` } } as any, after);
    expect(after.statusCode).toBeGreaterThanOrEqual(400);
  });
});
