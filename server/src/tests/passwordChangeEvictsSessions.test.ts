import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { prisma } from '../lib/prisma';
import { generateTokens } from '../utils/tokenUtils';
import { refresh } from '../controllers/authController';

/**
 * Changing a password must evict sessions opened before it.
 *
 * Refresh tokens are stateless JWTs with a 7-day life and nothing else revokes
 * them, so without the passwordChangedAt check a session already open keeps
 * working for a week after the password changes. The person most likely to
 * change their password is the person who thinks someone else has access, which
 * makes that gap the whole feature failing quietly.
 *
 * These tests drive the real refresh handler rather than asserting on a mock,
 * because what matters is the HTTP outcome a stale session gets.
 */

const uniq = `pwchange-${Date.now()}`;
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

beforeAll(async () => {
  const user = await prisma.user.create({
    data: { email: `${uniq}@test.local`, passwordHash: 'x', role: 'NEIGHBOR', updatedAt: new Date() },
  });
  userId = user.id;
});

afterAll(async () => {
  await prisma.user.delete({ where: { id: userId } }).catch(() => null);
});

describe('Password change evicts other sessions', () => {
  it('lets a session refresh normally when the password has never changed', async () => {
    const { refreshToken } = generateTokens({ id: userId, role: 'NEIGHBOR' });
    const res = mkRes();
    await refresh({ body: {}, headers: { cookie: `gc_refresh=${refreshToken}` } } as any, res);

    expect(res.statusCode).toBe(200);
    expect(res.payload?.accessToken).toBeTruthy();
  });

  it('refuses a refresh token minted before the password changed', async () => {
    const { refreshToken } = generateTokens({ id: userId, role: 'NEIGHBOR' });

    // The change happens a clear interval after the token was issued, so the
    // one-second tolerance for same-second issuance cannot mask the result.
    await prisma.user.update({
      where: { id: userId },
      data: { passwordChangedAt: new Date(Date.now() + 5_000) },
    });

    const res = mkRes();
    await refresh({ body: {}, headers: { cookie: `gc_refresh=${refreshToken}` } } as any, res);

    expect(res.statusCode).toBe(401);
    expect(res.payload?.error).toMatch(/password was changed/i);
  });

  it('accepts a token issued after the change, so the user is not locked out', async () => {
    // The person who just changed their password gets a working session.
    await prisma.user.update({
      where: { id: userId },
      data: { passwordChangedAt: new Date(Date.now() - 5_000) },
    });

    const { refreshToken } = generateTokens({ id: userId, role: 'NEIGHBOR' });
    const res = mkRes();
    await refresh({ body: {}, headers: { cookie: `gc_refresh=${refreshToken}` } } as any, res);

    expect(res.statusCode).toBe(200);
    expect(res.payload?.accessToken).toBeTruthy();
  });

  it('still refuses a token for a user that no longer exists', async () => {
    const { refreshToken } = generateTokens({ id: 'does-not-exist', role: 'NEIGHBOR' });
    const res = mkRes();
    await refresh({ body: {}, headers: { cookie: `gc_refresh=${refreshToken}` } } as any, res);
    expect(res.statusCode).toBe(401);
  });
});
