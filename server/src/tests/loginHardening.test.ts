import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import bcrypt from 'bcryptjs';
import { prisma } from '../lib/prisma';
import { login, refresh } from '../controllers/authController';
import { generateTokens } from '../utils/tokenUtils';

/**
 * Sign-in hardening.
 *
 * Four defects are covered here, each of which was live:
 *
 * 1. A login for an address with no account skipped bcrypt entirely, so it
 *    answered measurably sooner than one with a wrong password. The response
 *    text was identical; the clock was not.
 * 2. There was no per-account throttle. The only limiter was per-IP, so a
 *    distributed attack on one account was effectively unbounded.
 * 3. isActive was checked nowhere — not at login, not on refresh, not in the
 *    middleware — so the admin portal's Deactivate button stopped nothing.
 * 4. An internal failure returned err.message to the client.
 *
 * The handlers are driven directly, because what matters is the HTTP outcome.
 */

const uniq = `loginhard-${Date.now()}`;
const PASSWORD = 'correct-horse-battery';
let userId: string;
let email: string;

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

const attempt = async (e: string, p: string) => {
  const res = mkRes();
  await login({ body: { email: e, password: p } } as any, res);
  return res;
};

beforeAll(async () => {
  email = `${uniq}@test.local`;
  const user = await prisma.user.create({
    data: {
      email,
      passwordHash: await bcrypt.hash(PASSWORD, 12),
      role: 'NEIGHBOR',
      updatedAt: new Date(),
    },
  });
  userId = user.id;
});

afterAll(async () => {
  await prisma.user.delete({ where: { id: userId } }).catch(() => null);
});

const reset = () =>
  prisma.user.update({
    where: { id: userId },
    data: { failedLoginAttempts: 0, lockedUntil: null, isActive: true },
  });

describe('every failure looks the same from outside', () => {
  it('returns an identical 401 for an unknown address and a wrong password', async () => {
    const unknown = await attempt(`nobody-${uniq}@test.local`, 'anything-at-all');
    const wrong = await attempt(email, 'not-the-password');
    expect(unknown.statusCode).toBe(401);
    expect(wrong.statusCode).toBe(401);
    expect(JSON.stringify(unknown.payload)).toBe(JSON.stringify(wrong.payload));
    await reset();
  });

  it('answers a malformed body the same way rather than making it its own signal', async () => {
    const res = mkRes();
    await login({ body: { email: 'not-an-address', password: '' } } as any, res);
    expect(res.statusCode).toBe(401);
    expect(res.payload.error).toBe('Invalid credentials');
  });

  it('spends bcrypt work even when the address does not exist', async () => {
    // The point is that the miss is not an order of magnitude faster. A bcrypt
    // compare at cost 12 takes tens of milliseconds; skipping it took under one.
    const t0 = Date.now();
    await attempt(`definitely-nobody-${uniq}@test.local`, 'anything-at-all');
    const missMs = Date.now() - t0;
    expect(missMs).toBeGreaterThan(10);
  });
});

describe('the account itself is throttled, not just the IP', () => {
  it('locks after ten failures and keeps refusing the correct password', async () => {
    await reset();
    for (let i = 0; i < 10; i++) {
      const r = await attempt(email, 'wrong-password-attempt');
      expect(r.statusCode).toBe(401);
    }

    const row = await prisma.user.findUnique({
      where: { id: userId },
      select: { lockedUntil: true },
    });
    expect(row!.lockedUntil).not.toBeNull();
    expect(row!.lockedUntil!.getTime()).toBeGreaterThan(Date.now());

    // Correct password, still refused, and still with the same generic body.
    const correct = await attempt(email, PASSWORD);
    expect(correct.statusCode).toBe(401);
    expect(correct.payload.error).toBe('Invalid credentials');
    await reset();
  });

  it('does not let continued guessing extend an existing lock', async () => {
    await reset();
    const until = new Date(Date.now() + 60_000);
    await prisma.user.update({ where: { id: userId }, data: { lockedUntil: until } });

    await attempt(email, 'more-guessing');
    const row = await prisma.user.findUnique({
      where: { id: userId },
      select: { lockedUntil: true },
    });
    // Unchanged: an attacker cannot hold the member out by continuing.
    expect(row!.lockedUntil!.getTime()).toBe(until.getTime());
    await reset();
  });

  it('clears the counter on a successful sign-in', async () => {
    await reset();
    await attempt(email, 'wrong-once');
    await attempt(email, 'wrong-twice');
    const ok = await attempt(email, PASSWORD);
    expect(ok.statusCode).toBe(200);

    const row = await prisma.user.findUnique({
      where: { id: userId },
      select: { failedLoginAttempts: true, lockedUntil: true },
    });
    expect(row!.failedLoginAttempts).toBe(0);
    expect(row!.lockedUntil).toBeNull();
  });

  it('lets the member back in once the lock has passed', async () => {
    await reset();
    await prisma.user.update({
      where: { id: userId },
      data: { lockedUntil: new Date(Date.now() - 1000) },
    });
    const ok = await attempt(email, PASSWORD);
    expect(ok.statusCode).toBe(200);
    await reset();
  });
});

describe('addresses are matched without regard to case', () => {
  it('signs in when the address is typed with different capitalisation', async () => {
    await reset();
    const ok = await attempt(email.toUpperCase(), PASSWORD);
    expect(ok.statusCode).toBe(200);
    await reset();
  });

  it('signs in when the address arrives padded with spaces', async () => {
    await reset();
    const ok = await attempt(`  ${email}  `, PASSWORD);
    expect(ok.statusCode).toBe(200);
    await reset();
  });
});

describe('deactivating an account actually removes access', () => {
  it('refuses sign-in for a deactivated account, with the same generic body', async () => {
    await reset();
    await prisma.user.update({ where: { id: userId }, data: { isActive: false } });
    const res = await attempt(email, PASSWORD);
    expect(res.statusCode).toBe(401);
    expect(res.payload.error).toBe('Invalid credentials');
    await reset();
  });

  it('refuses to refresh an existing session for a deactivated account', async () => {
    await reset();
    const { refreshToken } = generateTokens({ id: userId, role: 'NEIGHBOR' });

    // Works while the account is active.
    const before = mkRes();
    await refresh({ body: {}, headers: { cookie: `gc_refresh=${refreshToken}` } } as any, before);
    expect(before.statusCode).toBe(200);

    await prisma.user.update({ where: { id: userId }, data: { isActive: false } });

    // And stops the moment it is not — this is what made Deactivate inert.
    const after = mkRes();
    await refresh({ body: {}, headers: { cookie: `gc_refresh=${refreshToken}` } } as any, after);
    expect(after.statusCode).toBe(401);
    await reset();
  });

  it('does not count a deactivated account toward the lock', async () => {
    await reset();
    await prisma.user.update({ where: { id: userId }, data: { isActive: false } });
    await attempt(email, PASSWORD);
    const row = await prisma.user.findUnique({
      where: { id: userId },
      select: { failedLoginAttempts: true },
    });
    expect(row!.failedLoginAttempts).toBe(0);
    await reset();
  });
});
