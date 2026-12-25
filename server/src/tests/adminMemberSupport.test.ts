import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import bcrypt from 'bcryptjs';
import { prisma } from '../lib/prisma';
import { editUser, resendUserConfirmation } from '../controllers/adminController';

/**
 * Admin support for a member whose confirmation email never arrived.
 *
 * Publishing a listing, buying and selling are all gated on confirmation, so a
 * member whose address was mistyped — or whose mail is being eaten — is stuck
 * until support can act. These two routes are that path.
 *
 * The deliberate limit: neither of them marks an address confirmed. Confirmation
 * exists to prove the member controls the address, and an admin cannot prove that
 * on someone's behalf. Support corrects the address and sends a fresh link; the
 * member still has to answer it.
 */

const uniq = `adminsup-${Date.now()}`;
let adminId: string;
let memberId: string;
let otherId: string;

const mkRes = () => {
  const r: any = {
    statusCode: 200,
    payload: null,
    status(c: number) { this.statusCode = c; return this; },
    json(p: any) { this.payload = p; return this; },
  };
  return r;
};

const asAdmin = (body: any = {}, params: any = {}) =>
  ({ user: { id: adminId, role: 'PLATFORM' }, body, params }) as any;

beforeAll(async () => {
  const passwordHash = await bcrypt.hash('not-a-real-password', 4);
  const admin = await prisma.user.create({
    data: { email: `${uniq}-admin@example.com`, passwordHash, role: 'PLATFORM', firstName: 'Ada' },
  });
  adminId = admin.id;

  const member = await prisma.user.create({
    data: { email: `${uniq}-member@example.com`, passwordHash, role: 'MERCHANT', firstName: 'Mo' },
  });
  memberId = member.id;

  const other = await prisma.user.create({
    data: { email: `${uniq}-taken@example.com`, passwordHash, role: 'NEIGHBOR', firstName: 'Ola' },
  });
  otherId = other.id;
});

afterAll(async () => {
  await prisma.emailVerificationToken.deleteMany({ where: { userId: { in: [adminId, memberId, otherId] } } });
  await prisma.adminAuditLog.deleteMany({ where: { adminId } });
  await prisma.user.deleteMany({ where: { id: { in: [adminId, memberId, otherId] } } });
});

describe('editUser — correcting a member address', () => {
  it('stores the address lowercased, so the member can still sign in', async () => {
    const res = mkRes();
    await editUser(asAdmin({ email: `${uniq}-MiXeD@Example.COM` }, { userId: memberId }), res);

    expect(res.statusCode).toBe(200);
    const row = await prisma.user.findUnique({ where: { id: memberId }, select: { email: true } });
    // Sign-in, password reset and the campaign tables all lower-case before they
    // look an address up. Stored as typed, this account would be unreachable.
    expect(row?.email).toBe(`${uniq}-mixed@example.com`);
  });

  it('clears an existing confirmation when the address changes', async () => {
    await prisma.user.update({ where: { id: memberId }, data: { emailVerifiedAt: new Date() } });

    const res = mkRes();
    await editUser(asAdmin({ email: `${uniq}-moved@example.com` }, { userId: memberId }), res);

    expect(res.statusCode).toBe(200);
    expect(res.payload.confirmationCleared).toBe(true);
    const row = await prisma.user.findUnique({ where: { id: memberId }, select: { emailVerifiedAt: true } });
    // Otherwise the account stays confirmed against an address nobody has ever
    // answered, which is precisely what the publish/buy/sell gate exists to stop.
    expect(row?.emailVerifiedAt).toBeNull();
  });

  it('leaves confirmation alone when the address is not the thing being edited', async () => {
    await prisma.user.update({ where: { id: memberId }, data: { emailVerifiedAt: new Date() } });

    const res = mkRes();
    await editUser(asAdmin({ firstName: 'Renamed' }, { userId: memberId }), res);

    expect(res.statusCode).toBe(200);
    expect(res.payload.confirmationCleared).toBe(false);
    const row = await prisma.user.findUnique({ where: { id: memberId }, select: { emailVerifiedAt: true } });
    expect(row?.emailVerifiedAt).not.toBeNull();
  });

  it('refuses a duplicate address with 409 rather than a 500', async () => {
    const res = mkRes();
    await editUser(asAdmin({ email: `${uniq}-taken@example.com` }, { userId: memberId }), res);

    expect(res.statusCode).toBe(409);
    // apiClient reads `error`; the admin screen reads `message`. Both must carry it.
    expect(res.payload.error).toMatch(/already uses that email/i);
    expect(res.payload.message).toMatch(/already uses that email/i);
  });

  it('answers 404 for a user that does not exist', async () => {
    const res = mkRes();
    await editUser(asAdmin({ firstName: 'Ghost' }, { userId: 'no-such-user-id' }), res);
    expect(res.statusCode).toBe(404);
  });
});

describe('resendUserConfirmation', () => {
  it('refuses to send to an address that is already confirmed', async () => {
    await prisma.user.update({ where: { id: memberId }, data: { emailVerifiedAt: new Date() } });

    const res = mkRes();
    await resendUserConfirmation(asAdmin({}, { userId: memberId }), res);

    expect(res.statusCode).toBe(409);
    expect(res.payload.error).toMatch(/already confirmed/i);
  });

  it('refuses to send to a deactivated account', async () => {
    await prisma.user.update({
      where: { id: memberId },
      data: { emailVerifiedAt: null, isActive: false },
    });

    const res = mkRes();
    await resendUserConfirmation(asAdmin({}, { userId: memberId }), res);

    expect(res.statusCode).toBe(409);
    expect(res.payload.error).toMatch(/deactivated/i);

    await prisma.user.update({ where: { id: memberId }, data: { isActive: true } });
  });

  it('never marks the address confirmed, even on a successful send', async () => {
    await prisma.user.update({ where: { id: memberId }, data: { emailVerifiedAt: null, isActive: true } });

    const res = mkRes();
    await resendUserConfirmation(asAdmin({}, { userId: memberId }), res);

    // Whether the mail actually left depends on the provider; what matters here is
    // that neither outcome confirms the address on the member's behalf.
    const row = await prisma.user.findUnique({ where: { id: memberId }, select: { emailVerifiedAt: true } });
    expect(row?.emailVerifiedAt).toBeNull();
  });

  it('records the attempt in the admin audit log', async () => {
    await prisma.user.update({ where: { id: memberId }, data: { emailVerifiedAt: null, isActive: true } });

    const res = mkRes();
    await resendUserConfirmation(asAdmin({}, { userId: memberId }), res);

    const entry = await prisma.adminAuditLog.findFirst({
      where: { adminId, action: 'RESEND_CONFIRMATION_EMAIL', targetId: memberId },
      orderBy: { createdAt: 'desc' },
    });
    expect(entry).not.toBeNull();
  });

  it('refuses a caller who is not PLATFORM', async () => {
    const res = mkRes();
    await resendUserConfirmation(
      { user: { id: memberId, role: 'MERCHANT' }, body: {}, params: { userId: memberId } } as any,
      res,
    );
    expect(res.statusCode).toBe(403);
  });
});
