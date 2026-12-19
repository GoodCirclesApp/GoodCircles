import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import { prisma } from '../lib/prisma';
import { sendVerification, consumeVerification } from '../services/emailVerificationService';
import {
  verifyEmail,
  resendVerification,
  verificationStatus,
} from '../controllers/emailVerificationController';

/**
 * Email confirmation.
 *
 * Nothing checked this before: anyone could register with any address,
 * including somebody else's, and the platform would then send that person
 * receipts and payout notices for an account they never opened.
 *
 * Nothing is gated on confirmation yet — that is a product decision — so these
 * tests cover the mechanics and the honesty of the responses, not access
 * control.
 */

const uniq = `verify-${Date.now()}`;
let userId: string;
let email: string;

const mkRes = () => {
  const r: any = {
    statusCode: 200,
    payload: null,
    status(c: number) { this.statusCode = c; return this; },
    json(p: any) { this.payload = p; return this; },
  };
  return r;
};

function hash(raw: string) {
  return crypto.createHash('sha256').update(raw).digest('hex');
}

async function issueRaw(opts: { expiresAt?: Date } = {}): Promise<string> {
  const raw = crypto.randomBytes(32).toString('hex');
  await prisma.emailVerificationToken.create({
    data: {
      userId,
      tokenHash: hash(raw),
      expiresAt: opts.expiresAt ?? new Date(Date.now() + 24 * 60 * 60 * 1000),
    },
  });
  return raw;
}

const unverify = () =>
  prisma.user.update({ where: { id: userId }, data: { emailVerifiedAt: null } });

beforeAll(async () => {
  email = `${uniq}@test.local`;
  const user = await prisma.user.create({
    data: {
      email,
      passwordHash: await bcrypt.hash('a-password-for-the-test', 12),
      role: 'NEIGHBOR',
      firstName: 'Test',
      updatedAt: new Date(),
    },
  });
  userId = user.id;
});

afterAll(async () => {
  await prisma.emailVerificationToken.deleteMany({ where: { userId } }).catch(() => null);
  await prisma.user.delete({ where: { id: userId } }).catch(() => null);
});

describe('a new account starts unconfirmed', () => {
  it('records no verification timestamp until the link is followed', async () => {
    const row = await prisma.user.findUnique({
      where: { id: userId },
      select: { emailVerifiedAt: true },
    });
    expect(row!.emailVerifiedAt).toBeNull();
  });

  it('reports the outstanding state to the signed-in app', async () => {
    const res = mkRes();
    await verificationStatus({ user: { id: userId } } as any, res);
    expect(res.statusCode).toBe(200);
    expect(res.payload.verified).toBe(false);
  });
});

describe('the raw token is never stored', () => {
  it('keeps only a SHA-256 hash', async () => {
    const raw = await issueRaw();
    const row = await prisma.emailVerificationToken.findUnique({
      where: { tokenHash: hash(raw) },
      select: { tokenHash: true },
    });
    expect(row).not.toBeNull();
    expect(row!.tokenHash).not.toBe(raw);
    expect(row!.tokenHash).toHaveLength(64);
    await prisma.emailVerificationToken.deleteMany({ where: { userId } });
  });
});

describe('following the link confirms the address', () => {
  it('marks it confirmed and reports success', async () => {
    await unverify();
    const raw = await issueRaw();
    const res = mkRes();
    await verifyEmail({ query: { token: raw } } as any, res);

    expect(res.statusCode).toBe(200);
    expect(res.payload.success).toBe(true);
    expect(res.payload.alreadyVerified).toBe(false);

    const row = await prisma.user.findUnique({
      where: { id: userId },
      select: { emailVerifiedAt: true },
    });
    expect(row!.emailVerifiedAt).not.toBeNull();
  });

  it('treats a second click on the same link as success, not an error', async () => {
    // The address is confirmed either way, which is what the person wanted.
    const raw = await issueRaw();
    const res = mkRes();
    await verifyEmail({ query: { token: raw } } as any, res);
    expect(res.statusCode).toBe(200);
    expect(res.payload.alreadyVerified).toBe(true);
    await prisma.emailVerificationToken.deleteMany({ where: { userId } });
  });
});

describe('a link is refused when it should be', () => {
  it('refuses a token that was never issued', async () => {
    await unverify();
    const res = mkRes();
    await verifyEmail({ query: { token: 'never-issued' } } as any, res);
    expect(res.statusCode).toBe(400);
    expect(res.payload.reason).toBe('INVALID');
  });

  it('refuses an expired token', async () => {
    await unverify();
    const raw = await issueRaw({ expiresAt: new Date(Date.now() - 1000) });
    const res = mkRes();
    await verifyEmail({ query: { token: raw } } as any, res);
    expect(res.statusCode).toBe(400);
    expect(res.payload.reason).toBe('EXPIRED');
    await prisma.emailVerificationToken.deleteMany({ where: { userId } });
  });

  it('refuses a spent token when the address is still unconfirmed', async () => {
    await unverify();
    const raw = await issueRaw();
    await prisma.emailVerificationToken.updateMany({
      where: { tokenHash: hash(raw) },
      data: { usedAt: new Date() },
    });
    const res = mkRes();
    await verifyEmail({ query: { token: raw } } as any, res);
    expect(res.statusCode).toBe(400);
    expect(res.payload.reason).toBe('USED');
    await prisma.emailVerificationToken.deleteMany({ where: { userId } });
  });

  it('says the address was NOT confirmed when the write fails', async () => {
    await unverify();
    const raw = await issueRaw();
    const spy = vi.spyOn(prisma, '$transaction').mockRejectedValueOnce(new Error('write failed'));
    const res = mkRes();
    await verifyEmail({ query: { token: raw } } as any, res);
    spy.mockRestore();
    expect(res.statusCode).toBe(500);
    expect(res.payload.error).toMatch(/NOT been confirmed/);

    const row = await prisma.user.findUnique({
      where: { id: userId },
      select: { emailVerifiedAt: true },
    });
    expect(row!.emailVerifiedAt).toBeNull();
    await prisma.emailVerificationToken.deleteMany({ where: { userId } });
  });
});

describe('issuing a new link retires the old ones', () => {
  it('invalidates an outstanding token when another is issued', async () => {
    await unverify();
    await prisma.emailVerificationToken.deleteMany({ where: { userId } });

    const first = await issueRaw();
    // sendVerification retires outstanding tokens before creating its own.
    await sendVerification(userId);

    const firstRow = await prisma.emailVerificationToken.findUnique({
      where: { tokenHash: hash(first) },
      select: { usedAt: true },
    });
    expect(firstRow!.usedAt).not.toBeNull();

    // And the old link is refused.
    const res = mkRes();
    await verifyEmail({ query: { token: first } } as any, res);
    expect(res.statusCode).toBe(400);
    await prisma.emailVerificationToken.deleteMany({ where: { userId } });
  });

  it('sends nothing for an address that is already confirmed', async () => {
    await prisma.user.update({
      where: { id: userId },
      data: { emailVerifiedAt: new Date() },
    });
    expect(await sendVerification(userId)).toBe(false);
    await unverify();
  });
});

describe('resend needs a signed-in member', () => {
  it('refuses an unauthenticated request rather than acting as a mailer', async () => {
    const res = mkRes();
    await resendVerification({} as any, res);
    expect(res.statusCode).toBe(401);
  });

  it('reports already-confirmed without issuing anything', async () => {
    await prisma.user.update({
      where: { id: userId },
      data: { emailVerifiedAt: new Date() },
    });
    await prisma.emailVerificationToken.deleteMany({ where: { userId } });

    const res = mkRes();
    await resendVerification({ user: { id: userId } } as any, res);
    expect(res.statusCode).toBe(200);
    expect(res.payload.alreadyVerified).toBe(true);

    const count = await prisma.emailVerificationToken.count({ where: { userId } });
    expect(count).toBe(0);
    await unverify();
  });

  it('does not report whether the send itself succeeded', async () => {
    await unverify();
    const res = mkRes();
    await resendVerification({ user: { id: userId } } as any, res);
    expect(res.statusCode).toBe(200);
    expect(res.payload.ok).toBe(true);
    // No field anywhere in the body reveals deliverability.
    expect(JSON.stringify(res.payload)).not.toMatch(/sent|deliver|bounce/i);
    await prisma.emailVerificationToken.deleteMany({ where: { userId } });
  });
});

describe('a deactivated account cannot be confirmed', () => {
  it('refuses the link once the account is deactivated', async () => {
    await unverify();
    const raw = await issueRaw();
    await prisma.user.update({ where: { id: userId }, data: { isActive: false } });

    const result = await consumeVerification(raw);
    expect(result).toEqual({ ok: false, reason: 'INVALID' });

    await prisma.user.update({ where: { id: userId }, data: { isActive: true } });
    await prisma.emailVerificationToken.deleteMany({ where: { userId } });
  });
});
