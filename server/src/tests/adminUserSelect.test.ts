import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import bcrypt from 'bcryptjs';
import { prisma } from '../lib/prisma';
import {
  ADMIN_USER_SELECT,
  getUsers,
  updateUserStatus,
  editUser,
} from '../controllers/adminController';

/**
 * No credential may leave in an admin response.
 *
 * All three of these handlers returned the raw Prisma row, so `passwordHash`
 * went to the browser on every user list, every activate/deactivate and every
 * profile edit — and `totpSecret` joined it the morning two-factor shipped,
 * because a column was added to the table and the query was never revisited.
 * That is the failure this file exists to catch: not a bad query written today,
 * but a new sensitive column added next month to a table three endpoints
 * return.
 *
 * The structural defence is that ADMIN_USER_SELECT is an allow-list, so a new
 * column is excluded until somebody adds it deliberately. These tests are the
 * tripwire for the case where somebody adds it without thinking.
 */

const SENSITIVE = ['passwordHash', 'totpSecret'] as const;

let adminId: string;
let targetId: string;

const mkRes = () => {
  const r: any = {
    statusCode: 200,
    payload: null,
    status(c: number) { this.statusCode = c; return this; },
    json(p: any) { this.payload = p; return this; },
  };
  return r;
};

const mkReq = (body: any, params: any, user: any) => ({
  body, params, user,
  ip: '203.0.113.11',
  socket: { remoteAddress: '203.0.113.11' },
  headers: { 'user-agent': 'TestAgent/1.0' },
}) as any;

beforeAll(async () => {
  const admin = await prisma.user.create({
    data: {
      email: `select-admin-${Date.now()}@example.test`,
      passwordHash: await bcrypt.hash('x', 10),
      firstName: 'Admin', lastName: 'User', role: 'PLATFORM', isActive: true,
    },
  });
  adminId = admin.id;

  const target = await prisma.user.create({
    data: {
      email: `select-target-${Date.now()}@example.test`,
      passwordHash: await bcrypt.hash('secret-password', 10),
      firstName: 'Target', lastName: 'User', role: 'NEIGHBOR', isActive: true,
      totpSecret: 'v1:pretend-encrypted-secret',
      totpEnabledAt: new Date(),
    },
  });
  targetId = target.id;
});

afterAll(async () => {
  await prisma.authEvent.deleteMany({ where: { userId: { in: [adminId, targetId] } } });
  await prisma.adminAuditLog.deleteMany({ where: { adminId } });
  await prisma.user.deleteMany({ where: { id: { in: [adminId, targetId] } } });
});

const asAdmin = () => ({ id: adminId, email: 'admin@test', role: 'PLATFORM' as const });

describe('ADMIN_USER_SELECT', () => {
  it('names no credential field', () => {
    for (const field of SENSITIVE) {
      expect(Object.keys(ADMIN_USER_SELECT)).not.toContain(field);
    }
  });

  it('still carries what the admin screens read', () => {
    // The seven the UI actually uses, plus the access-review field.
    for (const field of ['id', 'email', 'role', 'firstName', 'lastName', 'isActive', 'createdAt', 'totpEnabledAt']) {
      expect(ADMIN_USER_SELECT).toHaveProperty(field, true);
    }
  });
});

describe('no admin response carries a credential', () => {
  it('GET /admin/users', async () => {
    const res = mkRes();
    await getUsers(mkReq({}, {}, asAdmin()), res);

    expect(res.statusCode).toBe(200);
    expect(Array.isArray(res.payload)).toBe(true);
    expect(res.payload.length).toBeGreaterThan(0);

    for (const row of res.payload) {
      for (const field of SENSITIVE) expect(row).not.toHaveProperty(field);
    }
    // And it is still a useful payload, not an empty shell.
    const target = res.payload.find((u: any) => u.id === targetId);
    expect(target.email).toContain('select-target');
    expect(target.totpEnabledAt).toBeTruthy();
  });

  it('PUT /admin/users/:userId/status — the Deactivate button', async () => {
    const res = mkRes();
    await updateUserStatus(mkReq({ isActive: false }, { userId: targetId }, asAdmin()), res);

    expect(res.statusCode).toBe(200);
    for (const field of SENSITIVE) expect(res.payload).not.toHaveProperty(field);
    expect(res.payload.isActive).toBe(false);

    // Put it back, so the edit test below is not working on a disabled account.
    await prisma.user.update({ where: { id: targetId }, data: { isActive: true } });
  });

  it('PUT /admin/users/:userId — profile edit', async () => {
    const res = mkRes();
    await editUser(
      mkReq({ firstName: 'Renamed', lastName: 'User', role: 'NEIGHBOR' }, { userId: targetId }, asAdmin()),
      res,
    );

    expect(res.statusCode).toBe(200);
    for (const field of SENSITIVE) expect(res.payload).not.toHaveProperty(field);
    expect(res.payload.firstName).toBe('Renamed');
    // The flag this endpoint adds alongside the row still comes through.
    expect(res.payload).toHaveProperty('confirmationCleared');
  });

  it('the credential is still in the database — it was never deleted, only withheld', async () => {
    const row = await prisma.user.findUnique({
      where: { id: targetId },
      select: { passwordHash: true, totpSecret: true },
    });
    expect(row!.passwordHash).toBeTruthy();
    expect(row!.totpSecret).toBe('v1:pretend-encrypted-secret');
  });
});
