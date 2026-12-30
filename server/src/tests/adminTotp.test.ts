import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import bcrypt from 'bcryptjs';
import { prisma } from '../lib/prisma';
import { login } from '../controllers/authController';
import * as totpController from '../controllers/totpController';
import { totpCode } from '../utils/totp';
import { decryptField } from '../utils/fieldEncryption';

/**
 * Two-factor authentication on administrator accounts.
 *
 * Three properties are load-bearing, and each one has been a real outage or a
 * real breach somewhere:
 *
 *  1. Enrolment is INERT until a live code confirms it. Set the flag first and a
 *     mistyped secret locks the only administrator out of production, with no
 *     second account to undo it from.
 *  2. A wrong code counts toward the lockout. The check happens after the
 *     password is accepted, so if a correct password reset the counter first, a
 *     six-digit code could be guessed forever — 10^6 tries against a 30-second
 *     window is hours, not years.
 *  3. A recovery code works exactly once.
 */

const uniq = `totp-${Date.now()}`;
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

const mkReq = (body: any, user?: any) => ({
  body,
  user,
  ip: '203.0.113.7',
  socket: { remoteAddress: '203.0.113.7' },
  headers: { 'user-agent': 'TestAgent/1.0' },
}) as any;

/** Read the secret back out the way the server stores it, to compute a live code. */
async function liveCode(): Promise<string> {
  const u = await prisma.user.findUnique({ where: { id: userId }, select: { totpSecret: true } });
  return totpCode(decryptField(u!.totpSecret!));
}

const asAdmin = () => ({ id: userId, email, role: 'PLATFORM' as const });

beforeAll(async () => {
  // A 32-byte key, so the secret is encrypted at rest exactly as in production.
  process.env.FIELD_ENCRYPTION_KEY = 'a'.repeat(64);
  email = `${uniq}@example.test`;
  const user = await prisma.user.create({
    data: {
      email,
      passwordHash: await bcrypt.hash(PASSWORD, 10),
      firstName: 'Totp',
      lastName: 'Probe',
      role: 'PLATFORM',
      isActive: true,
    },
  });
  userId = user.id;
});

afterAll(async () => {
  await prisma.totpRecoveryCode.deleteMany({ where: { userId } });
  await prisma.authEvent.deleteMany({ where: { userId } });
  await prisma.user.delete({ where: { id: userId } }).catch(() => null);
});

describe('enrolment is inert until a live code confirms it', () => {
  it('begin returns something to scan but does NOT switch anything on', async () => {
    const res = mkRes();
    await totpController.begin(mkReq({}, asAdmin()), res);

    expect(res.statusCode).toBe(200);
    expect(res.payload.otpauthUri).toContain('otpauth://totp/');
    expect(res.payload.qrDataUrl.startsWith('data:image/png;base64,')).toBe(true);

    const u = await prisma.user.findUnique({ where: { id: userId } });
    expect(u!.totpSecret).toBeTruthy();
    expect(u!.totpEnabledAt).toBeNull();
  });

  it('stores the secret encrypted, not in the clear', async () => {
    const u = await prisma.user.findUnique({ where: { id: userId }, select: { totpSecret: true } });
    expect(u!.totpSecret!.startsWith('v1:')).toBe(true);
    // And it is the same secret the person was shown.
    expect(decryptField(u!.totpSecret!)).toMatch(/^[A-Z2-7]+$/);
  });

  it('a pending enrolment does not yet demand a code at sign-in', async () => {
    const res = mkRes();
    await login(mkReq({ email, password: PASSWORD }), res);
    expect(res.statusCode).toBe(200);
    expect(res.payload.token).toBeTruthy();
  });

  it('a wrong code does not switch it on', async () => {
    const res = mkRes();
    await totpController.confirm(mkReq({ code: '000000' }, asAdmin()), res);
    expect(res.statusCode).toBe(400);

    const u = await prisma.user.findUnique({ where: { id: userId } });
    expect(u!.totpEnabledAt).toBeNull();
  });

  it('a live code switches it on and issues ten recovery codes', async () => {
    const res = mkRes();
    await totpController.confirm(mkReq({ code: await liveCode() }, asAdmin()), res);

    expect(res.statusCode).toBe(200);
    expect(res.payload.enabled).toBe(true);
    expect(res.payload.recoveryCodes).toHaveLength(10);

    const u = await prisma.user.findUnique({ where: { id: userId } });
    expect(u!.totpEnabledAt).toBeInstanceOf(Date);

    // Stored as hashes only — there is nothing to show a second time.
    const stored = await prisma.totpRecoveryCode.findMany({ where: { userId } });
    expect(stored).toHaveLength(10);
    for (const row of stored) {
      expect(res.payload.recoveryCodes).not.toContain(row.codeHash);
      expect(row.codeHash).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  it('refuses a second enrolment while it is already on', async () => {
    const res = mkRes();
    await totpController.begin(mkReq({}, asAdmin()), res);
    expect(res.statusCode).toBe(409);
  });
});

describe('sign-in with a second factor', () => {
  it('a correct password alone is no longer enough', async () => {
    const res = mkRes();
    await login(mkReq({ email, password: PASSWORD }), res);

    expect(res.statusCode).toBe(401);
    expect(res.payload.totpRequired).toBe(true);
    expect(res.payload.token).toBeUndefined();
  });

  it('a correct password and a live code signs in', async () => {
    const res = mkRes();
    await login(mkReq({ email, password: PASSWORD, totpCode: await liveCode() }), res);

    expect(res.statusCode).toBe(200);
    expect(res.payload.token).toBeTruthy();
    // The long-lived pass goes in a cookie scripts cannot read, never the body.
    expect(res.payload.refreshToken).toBeUndefined();
    expect(res.cookies.gc_refresh.value).toBeTruthy();
    expect(res.cookies.gc_refresh.httpOnly).toBe(true);
  });

  it('a wrong password is still refused, code or not', async () => {
    const res = mkRes();
    await login(mkReq({ email, password: 'wrong', totpCode: await liveCode() }), res);
    expect(res.statusCode).toBe(401);
    expect(res.payload.token).toBeUndefined();
  });

  it('records the refusal, with the real reason, when no code is supplied', async () => {
    await prisma.authEvent.deleteMany({ where: { userId } });
    const res = mkRes();
    await login(mkReq({ email, password: PASSWORD }), res);

    const events = await prisma.authEvent.findMany({ where: { userId } });
    expect(events).toHaveLength(1);
    expect(events[0].succeeded).toBe(false);
    expect(events[0].reason).toContain('second factor');
  });
});

describe('a wrong code counts toward the lockout', () => {
  it('does not let a correct password reset the counter', async () => {
    await prisma.user.update({
      where: { id: userId },
      data: { failedLoginAttempts: 0, lockedUntil: null },
    });

    // Three wrong codes behind a CORRECT password.
    for (let i = 0; i < 3; i++) {
      const res = mkRes();
      await login(mkReq({ email, password: PASSWORD, totpCode: '000000' }), res);
      expect(res.statusCode).toBe(401);
    }

    const u = await prisma.user.findUnique({ where: { id: userId } });
    // If the counter were reset first, this would read 0 and the code would be
    // free to brute-force.
    expect(u!.failedLoginAttempts).toBe(3);
  });

  it('locks the account once the failures reach the limit', async () => {
    await prisma.user.update({
      where: { id: userId },
      data: { failedLoginAttempts: 9, lockedUntil: null },
    });

    const res = mkRes();
    await login(mkReq({ email, password: PASSWORD, totpCode: '000000' }), res);
    expect(res.statusCode).toBe(401);

    const u = await prisma.user.findUnique({ where: { id: userId } });
    expect(u!.lockedUntil).toBeInstanceOf(Date);
    expect(u!.lockedUntil!.getTime()).toBeGreaterThan(Date.now());
  });

  it('a successful sign-in clears the counter', async () => {
    await prisma.user.update({
      where: { id: userId },
      data: { failedLoginAttempts: 4, lockedUntil: null },
    });

    const res = mkRes();
    await login(mkReq({ email, password: PASSWORD, totpCode: await liveCode() }), res);
    expect(res.statusCode).toBe(200);

    const u = await prisma.user.findUnique({ where: { id: userId } });
    expect(u!.failedLoginAttempts).toBe(0);
    expect(u!.lockedUntil).toBeNull();
  });
});

describe('recovery codes', () => {
  let codes: string[];

  beforeAll(async () => {
    // Re-enrol to get a known set in hand.
    await prisma.totpRecoveryCode.deleteMany({ where: { userId } });
    await prisma.user.update({
      where: { id: userId },
      data: { totpSecret: null, totpEnabledAt: null, failedLoginAttempts: 0, lockedUntil: null },
    });
    await totpController.begin(mkReq({}, asAdmin()), mkRes());
    const res = mkRes();
    await totpController.confirm(mkReq({ code: await liveCode() }, asAdmin()), res);
    codes = res.payload.recoveryCodes;
  });

  it('signs in when the phone is gone', async () => {
    const res = mkRes();
    await login(mkReq({ email, password: PASSWORD, totpCode: codes[0] }), res);
    expect(res.statusCode).toBe(200);
    expect(res.payload.token).toBeTruthy();
  });

  it('burns the code — the same one does not work twice', async () => {
    const res = mkRes();
    await login(mkReq({ email, password: PASSWORD, totpCode: codes[0] }), res);
    expect(res.statusCode).toBe(401);

    await prisma.user.update({
      where: { id: userId },
      data: { failedLoginAttempts: 0, lockedUntil: null },
    });
  });

  it('accepts a code typed back without its dash or case', async () => {
    const res = mkRes();
    await login(mkReq({ email, password: PASSWORD, totpCode: codes[1].replace('-', '').toLowerCase() }), res);
    expect(res.statusCode).toBe(200);
  });

  it('refuses a code that was never issued', async () => {
    const res = mkRes();
    await login(mkReq({ email, password: PASSWORD, totpCode: 'ZZZZZ-ZZZZZ' }), res);
    expect(res.statusCode).toBe(401);

    await prisma.user.update({
      where: { id: userId },
      data: { failedLoginAttempts: 0, lockedUntil: null },
    });
  });

  it('reports how many are left', async () => {
    const res = mkRes();
    await totpController.getStatus(mkReq({}, asAdmin()), res);
    expect(res.payload.enabled).toBe(true);
    expect(res.payload.remainingRecoveryCodes).toBe(8); // two burned above
  });
});

describe('turning it off', () => {
  it('refuses without a valid code, and leaves it ON', async () => {
    const res = mkRes();
    await totpController.disable(mkReq({ code: '000000' }, asAdmin()), res);
    expect(res.statusCode).toBe(400);

    const u = await prisma.user.findUnique({ where: { id: userId } });
    expect(u!.totpEnabledAt).toBeInstanceOf(Date);
  });

  it('turns off with a live code, and retires every recovery code with it', async () => {
    const res = mkRes();
    await totpController.disable(mkReq({ code: await liveCode() }, asAdmin()), res);
    expect(res.statusCode).toBe(200);

    const u = await prisma.user.findUnique({ where: { id: userId } });
    expect(u!.totpEnabledAt).toBeNull();
    expect(u!.totpSecret).toBeNull();
    expect(await prisma.totpRecoveryCode.count({ where: { userId } })).toBe(0);
  });

  it('a password alone signs in again once it is off', async () => {
    await prisma.user.update({
      where: { id: userId },
      data: { failedLoginAttempts: 0, lockedUntil: null },
    });
    const res = mkRes();
    await login(mkReq({ email, password: PASSWORD }), res);
    expect(res.statusCode).toBe(200);
    expect(res.payload.token).toBeTruthy();
  });
});

describe('accounts without a second factor are untouched', () => {
  it('signs in on a password, and is not asked for a code', async () => {
    const other = await prisma.user.create({
      data: {
        email: `${uniq}-plain@example.test`,
        passwordHash: await bcrypt.hash(PASSWORD, 10),
        firstName: 'Plain', lastName: 'Probe', role: 'NEIGHBOR', isActive: true,
      },
    });

    const res = mkRes();
    await login(mkReq({ email: other.email, password: PASSWORD }), res);
    expect(res.statusCode).toBe(200);
    expect(res.payload.token).toBeTruthy();
    expect(res.payload.totpRequired).toBeUndefined();

    await prisma.authEvent.deleteMany({ where: { userId: other.id } });
    await prisma.user.delete({ where: { id: other.id } });
  });
});
