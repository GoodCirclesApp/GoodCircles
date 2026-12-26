import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import bcrypt from 'bcryptjs';
import { prisma } from '../lib/prisma';
import { anonymizeAccount, isAlreadyAnonymized, tombstoneFor } from '../services/accountErasureService';
import { anonymizeUserAccount } from '../controllers/adminController';
import { deleteMyAccount } from '../controllers/accountController';

/**
 * Right-to-erasure.
 *
 * `DATA_PRACTICES.md` tells people their identifiers will be removed on
 * request. The thing these tests exist to stop is that sentence quietly
 * becoming false — which it already had, in two ways:
 *
 *  - the address survived verbatim in `EmailRecipient.emailAddress`, one row
 *    per campaign email ever sent to them;
 *  - the address, IP and user agent survived in `AuthEvent`.
 *
 * So the assertions below are deliberately per-table rather than "the User row
 * looks scrubbed". A scrub that covers the obvious table and misses the copies
 * is the failure mode, and it looks fine from the admin screen.
 *
 * The other property under test is that erasure does NOT take the financial
 * records with it. A donation receipt may have been claimed on a tax return.
 */

let adminId: string;
let targetId: string;
let targetEmail: string;
let campaignId: string;

const mkRes = () => {
  const r: any = {
    statusCode: 200,
    payload: null,
    status(c: number) { this.statusCode = c; return this; },
    json(p: any) { this.payload = p; return this; },
  };
  return r;
};

const mkReq = (body: any, params: any, user?: any) => ({
  body, params, user,
  ip: '203.0.113.9',
  socket: { remoteAddress: '203.0.113.9' },
  headers: { 'user-agent': 'TestAgent/1.0' },
}) as any;

/** A member with the full spread of satellite rows an erasure has to reach. */
async function seedTarget(suffix: string) {
  const email = `erasure-${suffix}-${Date.now()}@example.test`;
  const user = await prisma.user.create({
    data: {
      email,
      passwordHash: await bcrypt.hash('original-password', 10),
      firstName: 'Real', lastName: 'Person',
      phone: '601-555-0100', address: '12 Front St, Meridian MS',
      role: 'NEIGHBOR', isActive: true,
      totpSecret: 'v1:pretend-encrypted-secret',
      totpEnabledAt: new Date(),
    },
  });

  await prisma.$transaction([
    prisma.waitlistEntry.create({
      data: {
        email, firstName: 'Real', zipCode: '39301', city: 'Meridian',
        state: 'MS', role: 'NEIGHBOR', inviteCode: `inv-${suffix}-${Date.now()}`,
        ipHash: 'abc123', verifyToken: `tok-${suffix}-${Date.now()}`,
        utmSource: 'facebook', utmCampaign: 'launch', referrer: 'https://example.test',
      },
    }),
    prisma.emailRecipient.create({
      data: { campaignId, userId: user.id, emailAddress: email, toName: 'Real Person', status: 'SENT' },
    }),
    // A second row keyed only by address, no userId — the shape mail sent before
    // signup leaves behind.
    prisma.emailRecipient.create({
      data: { campaignId, emailAddress: email, toName: 'Real Person', status: 'DELIVERED' },
    }),
    prisma.authEvent.create({
      data: { userId: user.id, email, event: 'SIGN_IN', succeeded: true, ipAddress: '198.51.100.4', userAgent: 'Firefox' },
    }),
    prisma.passwordResetToken.create({
      data: { userId: user.id, tokenHash: `reset-${suffix}`, expiresAt: new Date(Date.now() + 3600_000) },
    }),
    prisma.emailVerificationToken.create({
      data: { userId: user.id, tokenHash: `verify-${suffix}`, expiresAt: new Date(Date.now() + 3600_000) },
    }),
    prisma.totpRecoveryCode.create({
      data: { userId: user.id, codeHash: `hash-${suffix}` },
    }),
    // The financial record that must SURVIVE.
    prisma.creditLedger.create({
      data: { userId: user.id, amount: '25.00', entryType: 'ISSUED', source: 'TEST', circulationCount: 0 },
    }),
  ]);

  return { id: user.id, email };
}

async function cleanup(userId: string, email: string) {
  await prisma.creditLedger.deleteMany({ where: { userId } });
  await prisma.totpRecoveryCode.deleteMany({ where: { userId } });
  await prisma.emailVerificationToken.deleteMany({ where: { userId } });
  await prisma.passwordResetToken.deleteMany({ where: { userId } });
  await prisma.authEvent.deleteMany({ where: { userId } });
  await prisma.emailRecipient.deleteMany({ where: { OR: [{ userId }, { emailAddress: email }, { emailAddress: tombstoneFor(userId) }] } });
  await prisma.waitlistEntry.deleteMany({ where: { OR: [{ email }, { email: tombstoneFor(userId) }] } });
  await prisma.adminAuditLog.deleteMany({ where: { targetId: userId } });
  await prisma.user.delete({ where: { id: userId } }).catch(() => null);
}

beforeEach(async () => {
  const campaign = await prisma.emailCampaign.create({
    data: {
      type: 'TEST', status: 'SENT', subject: 'probe', bodyHtml: '<p>probe</p>',
      fromAddress: 'noreply@goodcircles.org', fromName: 'Good Circles', layoutVariant: 'DEFAULT',
    },
  });
  campaignId = campaign.id;

  const admin = await prisma.user.create({
    data: {
      email: `erasure-admin-${Date.now()}@example.test`,
      passwordHash: await bcrypt.hash('x', 10),
      firstName: 'Admin', lastName: 'User', role: 'PLATFORM', isActive: true,
    },
  });
  adminId = admin.id;

  const t = await seedTarget('a');
  targetId = t.id;
  targetEmail = t.email;
});

afterEach(async () => {
  await cleanup(targetId, targetEmail);
  await prisma.adminAuditLog.deleteMany({ where: { adminId } });
  await prisma.user.delete({ where: { id: adminId } }).catch(() => null);
  await prisma.emailRecipient.deleteMany({ where: { campaignId } });
  await prisma.emailCampaign.delete({ where: { id: campaignId } }).catch(() => null);
});

describe('the scrub reaches every table that holds a copy', () => {
  it('removes the identifiers from the User row', async () => {
    await anonymizeAccount(targetId);
    const u = await prisma.user.findUnique({ where: { id: targetId } });

    expect(u!.email).toBe(tombstoneFor(targetId));
    expect(u!.firstName).toBe('Deleted');
    expect(u!.lastName).toBe('User');
    expect(u!.phone).toBeNull();
    expect(u!.address).toBeNull();
    expect(u!.isActive).toBe(false);
  });

  it('retires the credentials, which belong to a person who asked to be forgotten', async () => {
    const before = await prisma.user.findUnique({ where: { id: targetId } });
    await anonymizeAccount(targetId);
    const after = await prisma.user.findUnique({ where: { id: targetId } });

    expect(after!.passwordHash).not.toBe(before!.passwordHash);
    expect(after!.passwordHash.startsWith('erased:')).toBe(true);
    expect(after!.totpSecret).toBeNull();
    expect(after!.totpEnabledAt).toBeNull();
    expect(after!.passwordChangedAt).toBeInstanceOf(Date);
  });

  it('scrubs the waitlist row, which is matched on address not FK', async () => {
    await anonymizeAccount(targetId);
    const w = await prisma.waitlistEntry.findFirst({ where: { email: tombstoneFor(targetId) } });

    expect(w).toBeTruthy();
    expect(w!.firstName).toBeNull();
    expect(w!.zipCode).toBeNull();
    expect(w!.city).toBeNull();
    expect(w!.ipHash).toBeNull();
    expect(w!.verifyToken).toBeNull();
    expect(w!.utmSource).toBeNull();
    expect(await prisma.waitlistEntry.count({ where: { email: targetEmail } })).toBe(0);
  });

  it('scrubs EmailRecipient — the gap that made erasure a half-truth', async () => {
    await anonymizeAccount(targetId);

    // Both rows: the one linked by userId and the one keyed only by address.
    expect(await prisma.emailRecipient.count({ where: { emailAddress: targetEmail } })).toBe(0);
    const rows = await prisma.emailRecipient.findMany({ where: { emailAddress: tombstoneFor(targetId) } });
    expect(rows).toHaveLength(2);
    for (const r of rows) expect(r.toName).toBeNull();
  });

  it('scrubs AuthEvent of address, IP and user agent, keeping the security record', async () => {
    await anonymizeAccount(targetId);
    const events = await prisma.authEvent.findMany({ where: { userId: targetId } });

    expect(events).toHaveLength(1);
    expect(events[0].email).toBe(tombstoneFor(targetId));
    expect(events[0].ipAddress).toBeNull();
    expect(events[0].userAgent).toBeNull();
    // The event itself survives — it is the security record, not the person.
    expect(events[0].event).toBe('SIGN_IN');
    expect(events[0].succeeded).toBe(true);
  });

  it('deletes live tokens and recovery codes, which are loose ends not records', async () => {
    await anonymizeAccount(targetId);
    expect(await prisma.passwordResetToken.count({ where: { userId: targetId } })).toBe(0);
    expect(await prisma.emailVerificationToken.count({ where: { userId: targetId } })).toBe(0);
    expect(await prisma.totpRecoveryCode.count({ where: { userId: targetId } })).toBe(0);
  });

  it('reports per-table counts, so the audit record can say what was reached', async () => {
    const result = await anonymizeAccount(targetId);
    expect(result.scrubbed.waitlistEntries).toBe(1);
    expect(result.scrubbed.emailRecipients).toBe(2);
    expect(result.scrubbed.authEvents).toBe(1);
    expect(result.scrubbed.resetTokens).toBe(1);
    expect(result.scrubbed.verificationTokens).toBe(1);
    expect(result.scrubbed.recoveryCodes).toBe(1);
  });
});

describe('what erasure must NOT take with it', () => {
  it('leaves the financial record standing, de-identified', async () => {
    await anonymizeAccount(targetId);

    const ledger = await prisma.creditLedger.findMany({ where: { userId: targetId } });
    expect(ledger).toHaveLength(1);
    expect(Number(ledger[0].amount)).toBe(25);
    // Still linked to the row, which no longer names anybody.
    const u = await prisma.user.findUnique({ where: { id: targetId } });
    expect(u!.email).toBe(tombstoneFor(targetId));
  });

  it('does not delete the user row itself', async () => {
    await anonymizeAccount(targetId);
    expect(await prisma.user.findUnique({ where: { id: targetId } })).toBeTruthy();
  });
});

describe('the administrator path and its guards', () => {
  const asAdmin = () => ({ id: adminId, email: 'admin@test', role: 'PLATFORM' as const });

  it('refuses without an explicit confirm', async () => {
    const res = mkRes();
    await anonymizeUserAccount(mkReq({ reason: 'emailed support' }, { userId: targetId }, asAdmin()), res);
    expect(res.statusCode).toBe(400);

    const u = await prisma.user.findUnique({ where: { id: targetId } });
    expect(u!.email).toBe(targetEmail);
  });

  it('refuses without a reason, because the audit row is the evidence', async () => {
    const res = mkRes();
    await anonymizeUserAccount(mkReq({ confirm: true }, { userId: targetId }, asAdmin()), res);
    expect(res.statusCode).toBe(400);
    expect(String(res.payload.error)).toContain('reason');
  });

  it('refuses a non-PLATFORM caller', async () => {
    const res = mkRes();
    await anonymizeUserAccount(
      mkReq({ confirm: true, reason: 'x1' }, { userId: targetId }, { id: adminId, role: 'PLATFORM_VIEWER' }),
      res,
    );
    expect(res.statusCode).toBe(403);
  });

  it('refuses to anonymize the account the admin is signed in as', async () => {
    const res = mkRes();
    await anonymizeUserAccount(
      mkReq({ confirm: true, reason: 'emailed support' }, { userId: adminId }, asAdmin()),
      res,
    );
    expect(res.statusCode).toBe(400);

    const me = await prisma.user.findUnique({ where: { id: adminId } });
    expect(me!.isActive).toBe(true);
  });

  it('refuses to point erasure at another administrator account', async () => {
    const other = await prisma.user.create({
      data: {
        email: `erasure-viewer-${Date.now()}@example.test`,
        passwordHash: await bcrypt.hash('x', 10),
        firstName: 'View', lastName: 'Only', role: 'PLATFORM_VIEWER', isActive: true,
      },
    });

    const res = mkRes();
    await anonymizeUserAccount(
      mkReq({ confirm: true, reason: 'tidying up' }, { userId: other.id }, asAdmin()),
      res,
    );
    expect(res.statusCode).toBe(403);
    expect(String(res.payload.error)).toContain('Administrator accounts');

    const still = await prisma.user.findUnique({ where: { id: other.id } });
    expect(still!.email).toBe(other.email);
    await prisma.user.delete({ where: { id: other.id } });
  });

  it('404s on an account that does not exist', async () => {
    const res = mkRes();
    await anonymizeUserAccount(
      mkReq({ confirm: true, reason: 'emailed support' }, { userId: 'no-such-id' }, asAdmin()),
      res,
    );
    expect(res.statusCode).toBe(404);
  });

  it('erases on a confirmed request, and names the ADMIN as the actor', async () => {
    const res = mkRes();
    await anonymizeUserAccount(
      mkReq({ confirm: true, reason: 'emailed support 2026-12-26' }, { userId: targetId }, asAdmin()),
      res,
    );

    expect(res.statusCode).toBe(200);
    expect(res.payload.ok).toBe(true);

    const u = await prisma.user.findUnique({ where: { id: targetId } });
    expect(u!.email).toBe(tombstoneFor(targetId));

    const audit = await prisma.adminAuditLog.findFirst({
      where: { targetId, action: 'ACCOUNT_ANONYMIZED_BY_ADMIN' },
    });
    expect(audit).toBeTruthy();
    // The member did not press the button; the record must not imply they did.
    expect(audit!.adminId).toBe(adminId);
    expect(audit!.detail).toContain('emailed support 2026-12-26');
    expect(audit!.detail).toContain('mail recipients 2');
  });

  it('refuses an account that has already been anonymized', async () => {
    await anonymizeAccount(targetId);

    const res = mkRes();
    await anonymizeUserAccount(
      mkReq({ confirm: true, reason: 'emailed support' }, { userId: targetId }, asAdmin()),
      res,
    );
    expect(res.statusCode).toBe(409);
  });

  it('reports inbound support mail rather than deleting it', async () => {
    await prisma.inboundEmail.create({
      data: {
        fromAddress: targetEmail, fromName: 'Real Person',
        toAddress: 'support@goodcircles.org', subject: 'a question', textBody: 'hello',
      },
    });

    const res = mkRes();
    await anonymizeUserAccount(
      mkReq({ confirm: true, reason: 'emailed support' }, { userId: targetId }, asAdmin()),
      res,
    );

    expect(res.statusCode).toBe(200);
    expect(res.payload.retainedForReview.inboundEmails).toBe(1);
    expect(String(res.payload.message)).toContain('NOT');
    // Still there: deleting correspondence is a human decision.
    expect(await prisma.inboundEmail.count({ where: { fromAddress: targetEmail } })).toBe(1);

    await prisma.inboundEmail.deleteMany({ where: { fromAddress: targetEmail } });
  });
});

describe('the two paths cannot drift apart', () => {
  it('self-service scrubs exactly what the admin path scrubs', async () => {
    // Erase one account through each path and compare the resulting rows.
    const second = await seedTarget('b');

    await anonymizeUserAccount(
      mkReq({ confirm: true, reason: 'emailed support' }, { userId: targetId }, { id: adminId, role: 'PLATFORM' }),
      mkRes(),
    );
    await deleteMyAccount(
      mkReq({ confirm: true }, {}, { id: second.id, email: second.email, role: 'NEIGHBOR' }),
      mkRes(),
    );

    const viaAdmin = await prisma.user.findUnique({ where: { id: targetId } });
    const viaSelf = await prisma.user.findUnique({ where: { id: second.id } });

    const shape = (u: any) => ({
      email: u.email.replace(u.id, '<id>'),
      firstName: u.firstName, lastName: u.lastName,
      phone: u.phone, address: u.address, isActive: u.isActive,
      totpSecret: u.totpSecret, totpEnabledAt: u.totpEnabledAt,
      hashErased: u.passwordHash.startsWith('erased:'),
    });
    expect(shape(viaSelf)).toEqual(shape(viaAdmin));

    // And the satellite tables came out the same way.
    for (const id of [targetId, second.id]) {
      expect(await prisma.passwordResetToken.count({ where: { userId: id } })).toBe(0);
      expect(await prisma.totpRecoveryCode.count({ where: { userId: id } })).toBe(0);
      expect(await prisma.emailRecipient.count({ where: { emailAddress: tombstoneFor(id) } })).toBe(2);
      const ev = await prisma.authEvent.findMany({ where: { userId: id } });
      expect(ev.every(e => e.ipAddress === null && e.userAgent === null)).toBe(true);
    }

    await cleanup(second.id, second.email);
  });

  it('isAlreadyAnonymized is false before and true after', async () => {
    expect(await isAlreadyAnonymized(targetId)).toBe(false);
    await anonymizeAccount(targetId);
    expect(await isAlreadyAnonymized(targetId)).toBe(true);
  });
});
