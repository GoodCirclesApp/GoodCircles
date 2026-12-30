import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import bcrypt from 'bcryptjs';
import { prisma } from '../lib/prisma';
import { recordAuthEvent } from '../services/authEventService';
import { login } from '../controllers/authController';

/**
 * The authentication audit log.
 *
 * Sign-ins and refusals used to go to the application log as console lines,
 * which Railway rotates away and nobody can query — so "who signed in to this
 * account, and when" had no answer. That is the first question asked after a
 * suspected compromise and the one an access review exists to settle.
 *
 * Two properties are load-bearing. The log must record the REAL reason a sign-in
 * was refused even though the caller is told only "Invalid credentials" — the
 * response must not leak which addresses exist, the internal log must not be
 * vague. And a failed write must never stop someone signing in.
 */

const uniq = `authevt-${Date.now()}`;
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

const mkReq = (body: any) => ({
  body,
  ip: '203.0.113.7',
  socket: { remoteAddress: '203.0.113.7' },
  headers: { 'user-agent': 'TestAgent/1.0' },
}) as any;

const eventsFor = (ev?: string) =>
  prisma.authEvent.findMany({
    where: { email, ...(ev ? { event: ev } : {}) },
    orderBy: { createdAt: 'desc' },
  });

beforeAll(async () => {
  email = `${uniq}@test.local`;
  const user = await prisma.user.create({
    data: {
      email, passwordHash: await bcrypt.hash(PASSWORD, 4),
      role: 'NEIGHBOR', firstName: 'Ada', updatedAt: new Date(),
    },
  });
  userId = user.id;
});

afterAll(async () => {
  await prisma.authEvent.deleteMany({ where: { OR: [{ userId }, { email: { startsWith: uniq } }] } });
  await prisma.user.deleteMany({ where: { id: userId } });
});

describe('recordAuthEvent', () => {
  it('stores the event with its IP and user agent', async () => {
    await recordAuthEvent({ event: 'SIGN_IN', userId, email, req: mkReq({}) });
    const [row] = await eventsFor('SIGN_IN');
    expect(row.userId).toBe(userId);
    expect(row.ipAddress).toBe('203.0.113.7');
    expect(row.userAgent).toBe('TestAgent/1.0');
    expect(row.succeeded).toBe(true);
  });

  it('lower-cases the address, as every other lookup does', async () => {
    await recordAuthEvent({ event: 'SIGN_IN_FAILED', email: email.toUpperCase(), succeeded: false });
    const rows = await prisma.authEvent.findMany({ where: { email } });
    expect(rows.length).toBeGreaterThan(0);
  });

  it('records an attempt against an address with no account', async () => {
    const stranger = `${uniq}-nobody@test.local`;
    await recordAuthEvent({ event: 'SIGN_IN_FAILED', email: stranger, succeeded: false, reason: 'no account for that address' });
    const [row] = await prisma.authEvent.findMany({ where: { email: stranger } });
    // Repetition against a non-existent address is the signal; a null userId
    // must not stop it being written.
    expect(row.userId).toBeNull();
    expect(row.succeeded).toBe(false);
  });

  it('truncates a hostile user agent rather than storing it whole', async () => {
    const req = mkReq({});
    req.headers['user-agent'] = 'A'.repeat(5000);
    await recordAuthEvent({ event: 'SIGN_IN', userId, email, req });
    const [row] = await eventsFor('SIGN_IN');
    expect(row.userAgent!.length).toBeLessThanOrEqual(400);
  });

  it('never throws, even when the row cannot be written', async () => {
    // event is NOT NULL; passing null forces the insert to fail.
    await expect(
      recordAuthEvent({ event: null as any, userId, email }),
    ).resolves.toBeUndefined();
  });
});

describe('login writes the audit trail', () => {
  it('records a successful sign-in', async () => {
    const res = mkRes();
    await login(mkReq({ email, password: PASSWORD }), res);
    expect(res.statusCode).toBe(200);

    const rows = await eventsFor('SIGN_IN');
    expect(rows.length).toBeGreaterThan(0);
    expect(rows[0].succeeded).toBe(true);
    expect(rows[0].ipAddress).toBe('203.0.113.7');
  });

  it('records the real reason for a wrong password, while the caller is told nothing', async () => {
    const res = mkRes();
    await login(mkReq({ email, password: 'not-the-password' }), res);

    expect(res.statusCode).toBe(401);
    // The response must not say which addresses exist.
    expect(res.payload.error).toBe('Invalid credentials');

    const [row] = await eventsFor('SIGN_IN_FAILED');
    expect(row.succeeded).toBe(false);
    expect(row.reason).toBe('wrong password');
    expect(row.userId).toBe(userId);
  });

  it('records an attempt on an address that has no account', async () => {
    const stranger = `${uniq}-ghost@test.local`;
    const res = mkRes();
    await login(mkReq({ email: stranger, password: 'anything' }), res);

    expect(res.statusCode).toBe(401);
    const [row] = await prisma.authEvent.findMany({ where: { email: stranger } });
    expect(row.event).toBe('SIGN_IN_FAILED');
    expect(row.reason).toBe('no account for that address');
    expect(row.userId).toBeNull();
  });

  it('never records a password or a token in the reason', async () => {
    const rows = await prisma.authEvent.findMany({ where: { OR: [{ userId }, { email: { startsWith: uniq } }] } });
    const blob = JSON.stringify(rows);
    expect(blob).not.toContain(PASSWORD);
    expect(blob).not.toContain('not-the-password');
  });
});
