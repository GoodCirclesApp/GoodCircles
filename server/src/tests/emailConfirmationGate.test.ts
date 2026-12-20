import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import bcrypt from 'bcryptjs';
import { prisma } from '../lib/prisma';
import { requireConfirmedEmail } from '../middleware/emailConfirmedMiddleware';

/**
 * The publish / buy / sell gate.
 *
 * Confirmation now blocks three things: putting a listing in front of shoppers,
 * buying, and selling. Deleting your own listing is deliberately not blocked.
 *
 * These tests drive the middleware itself rather than each route, because the
 * route wiring is a one-line application of it and the behaviour that matters —
 * what it allows, what it refuses, what it says, and which way it fails — lives
 * here.
 */

const uniq = `gate-${Date.now()}`;
let userId: string;

const mkRes = () => {
  const r: any = {
    statusCode: 200,
    payload: null,
    status(c: number) { this.statusCode = c; return this; },
    json(p: any) { this.payload = p; return this; },
  };
  return r;
};

const run = async (reqUser: any) => {
  const res = mkRes();
  let nextCalled = false;
  await requireConfirmedEmail({ user: reqUser, path: '/listings' } as any, res, () => {
    nextCalled = true;
  });
  return { res, nextCalled };
};

beforeAll(async () => {
  const user = await prisma.user.create({
    data: {
      email: `${uniq}@test.local`,
      passwordHash: await bcrypt.hash('a-password-for-the-test', 12),
      role: 'MERCHANT',
      updatedAt: new Date(),
    },
  });
  userId = user.id;
});

afterAll(async () => {
  await prisma.user.delete({ where: { id: userId } }).catch(() => null);
});

describe('an unconfirmed member is refused', () => {
  it('blocks the action with 403 and does not continue', async () => {
    await prisma.user.update({ where: { id: userId }, data: { emailVerifiedAt: null } });
    const { res, nextCalled } = await run({ id: userId });
    expect(nextCalled).toBe(false);
    expect(res.statusCode).toBe(403);
    expect(res.payload.reason).toBe('EMAIL_NOT_CONFIRMED');
  });

  it('names the address and says what to do, rather than just refusing', async () => {
    await prisma.user.update({ where: { id: userId }, data: { emailVerifiedAt: null } });
    const { res } = await run({ id: userId });
    // A 403 that only says "not confirmed" leaves someone stuck with no next step.
    expect(res.payload.error).toContain(`${uniq}@test.local`);
    expect(res.payload.error).toMatch(/new one|settings/i);
  });
});

describe('a confirmed member passes straight through', () => {
  it('calls next and writes no response', async () => {
    await prisma.user.update({
      where: { id: userId },
      data: { emailVerifiedAt: new Date() },
    });
    const { res, nextCalled } = await run({ id: userId });
    expect(nextCalled).toBe(true);
    expect(res.payload).toBeNull();
  });

  it('takes effect immediately rather than when the token expires', async () => {
    // The check reads the database rather than the JWT, so confirming works at
    // once for a session that was already open.
    await prisma.user.update({ where: { id: userId }, data: { emailVerifiedAt: null } });
    expect((await run({ id: userId })).nextCalled).toBe(false);

    await prisma.user.update({ where: { id: userId }, data: { emailVerifiedAt: new Date() } });
    expect((await run({ id: userId })).nextCalled).toBe(true);
  });
});

describe('it refuses rather than guesses', () => {
  it('rejects an unauthenticated request', async () => {
    const { res, nextCalled } = await run(undefined);
    expect(nextCalled).toBe(false);
    expect(res.statusCode).toBe(401);
  });

  it('rejects a token whose user no longer exists', async () => {
    const { res, nextCalled } = await run({ id: 'a-user-id-that-does-not-exist' });
    expect(nextCalled).toBe(false);
    expect(res.statusCode).toBe(401);
  });

  it('fails closed when the database is unreachable', async () => {
    // These guard publishing and money movement, so a database wobble must not
    // become an open door.
    const spy = vi.spyOn(prisma.user, 'findUnique').mockRejectedValueOnce(new Error('db down'));
    const { res, nextCalled } = await run({ id: userId });
    spy.mockRestore();
    expect(nextCalled).toBe(false);
    expect(res.statusCode).toBe(503);
    expect(res.payload.reason).toBe('CONFIRMATION_CHECK_FAILED');
  });
});
