import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { prisma } from '../lib/prisma';
import { generateTokens, ADMIN_SESSION_SECONDS, SessionExpired } from '../utils/tokenUtils';
import { refresh, getProfile } from '../controllers/authController';
import { changeAdminPassword } from '../controllers/adminController';
import { authenticateToken } from '../middleware/authMiddleware';
import { allowedOrigins, cspDirectives } from '../utils/browserPolicy';

const uniq = `sess-${Date.now()}`;
const now = () => Math.floor(Date.now() / 1000);
let admin: any;

const mkRes = () => ({
  statusCode: 200, payload: null as any, cookies: {} as any,
  status(c: number) { this.statusCode = c; return this; },
  json(p: any) { this.payload = p; return this; },
  cookie(n: string, v: string, o: any) { this.cookies[n] = { value: v, ...o }; return this; },
  clearCookie(n: string) { this.cookies[n] = null; return this; },
}) as any;
const refreshWith = async (token: string) => {
  const res = mkRes();
  await refresh({ body: {}, headers: { cookie: `other=1; gc_refresh=${token}` } } as any, res);
  return res;
};
const gate = (token: string, originalUrl: string) => {
  const res = mkRes(); let passed = false;
  authenticateToken({ headers: { authorization: `Bearer ${token}` }, originalUrl } as any, res, () => { passed = true; });
  return { passed, res };
};

beforeAll(async () => {
  admin = await prisma.user.create({ data: {
    email: `${uniq}@test.local`, passwordHash: await bcrypt.hash('old-password-1', 4),
    role: 'PLATFORM', totpEnabledAt: new Date(), totpSecret: 'encrypted-blob', updatedAt: new Date(),
  } });
});
afterAll(async () => {
  await prisma.user.delete({ where: { id: admin.id } }).catch(() => null);
});

describe('admin sessions end four hours after sign-in', () => {
  it('refreshing does not buy more time', async () => {
    const start = now() - 3 * 3600;
    const res = await refreshWith(generateTokens(admin, start).refreshToken);
    expect(res.statusCode).toBe(200);
    const next: any = jwt.decode(res.cookies.gc_refresh.value);
    expect(next.sst).toBe(start);
    expect(Math.abs(next.exp - (start + ADMIN_SESSION_SECONDS))).toBeLessThanOrEqual(1);
  });
  it('the short pass cannot outlive the session either', () => {
    const start = now() - ADMIN_SESSION_SECONDS + 60;
    const t: any = jwt.decode(generateTokens(admin, start).accessToken);
    expect(t.exp - now()).toBeLessThanOrEqual(61);
  });
  it('nothing is issued after four hours', () => {
    expect(() => generateTokens(admin, now() - ADMIN_SESSION_SECONDS - 1)).toThrow(SessionExpired);
  });
  it('an admin pass from before this rule is refused', async () => {
    const old = jwt.sign({ sub: admin.id }, process.env.JWT_REFRESH_SECRET || process.env.JWT_SECRET || 'default_secret', { expiresIn: '7d' });
    expect((await refreshWith(old)).statusCode).toBe(401);
  });
  it('members keep a rolling seven days', () => {
    expect(generateTokens({ id: 'x', role: 'NEIGHBOR' }).refreshMaxAgeSeconds).toBe(7 * 86400);
  });
});

describe('the long-lived pass', () => {
  it('is not accepted from the request body', async () => {
    const res = mkRes();
    await refresh({ body: { refreshToken: generateTokens(admin).refreshToken }, headers: {} } as any, res);
    expect(res.statusCode).toBe(401);
  });
  it('is not returned to page code on refresh', async () => {
    const res = await refreshWith(generateTokens(admin).refreshToken);
    expect(Object.keys(res.payload)).toEqual(['accessToken']);
    expect(res.cookies.gc_refresh).toMatchObject({ httpOnly: true, sameSite: 'strict', path: '/api/auth' });
  });
});

describe('every admin needs a second factor', () => {
  for (const role of ['PLATFORM', 'PLATFORM_VIEWER']) {
    it(`${role} without one can reach only the setup and sign-in routes`, () => {
      const { accessToken } = generateTokens({ id: 'a', role, totpEnabledAt: null });
      expect(gate(accessToken, '/api/admin/users').res.payload.secondFactorRequired).toBe(true);
      expect(gate(accessToken, '/api/merchant/x?u=/api/auth/').passed).toBe(false);
      expect(gate(accessToken, '/api/admin/totp/begin').passed).toBe(true);
      expect(gate(accessToken, '/api/auth/profile').passed).toBe(true);
    });
  }
  it('an admin with one, and any member, passes', () => {
    expect(gate(generateTokens(admin).accessToken, '/api/admin/users').passed).toBe(true);
    expect(gate(generateTokens({ id: 'n', role: 'NEIGHBOR' }).accessToken, '/api/neighbor/x').passed).toBe(true);
  });
});

it('the profile never carries the password hash or the authenticator secret', async () => {
  const res = mkRes();
  await getProfile({ user: { id: admin.id } } as any, res);
  expect(res.payload.email).toBe(admin.email);
  expect(res.payload).not.toHaveProperty('passwordHash');
  expect(res.payload).not.toHaveProperty('totpSecret');
});

it('changing the admin password ends other sessions but not this one', async () => {
  const stolen = generateTokens(admin, now() - 60);
  // Issued a minute ago, as a stolen pass would be.
  const p: any = jwt.decode(stolen.refreshToken);
  const older = jwt.sign({ sub: p.sub, sst: p.sst, iat: now() - 60, exp: p.exp }, process.env.JWT_REFRESH_SECRET || process.env.JWT_SECRET || 'default_secret');
  expect((await refreshWith(older)).statusCode).toBe(200);
  const res = mkRes();
  await changeAdminPassword({ user: { id: admin.id, role: 'PLATFORM' }, body: { currentPassword: 'old-password-1', newPassword: 'new-password-22' }, headers: {} } as any, res);
  expect(res.payload).toEqual({ success: true });
  expect((await refreshWith(older)).statusCode).toBe(401);
  expect((await refreshWith(res.cookies.gc_refresh.value)).statusCode).toBe(200);
});

describe('browser policy', () => {
  const prod = { NODE_ENV: 'production', ALLOWED_ORIGINS: 'https://goodcircles-production.up.railway.app, https://partner.example' } as any;
  it('allows our own sites and refuses the rest', () => {
    const o = allowedOrigins(prod);
    expect(o.has('https://www.goodcircles.org')).toBe(true);
    expect(o.has('https://partner.example')).toBe(true);
    for (const bad of ['https://evil.example', 'https://goodcircles.org.evil.example', 'http://localhost:3000', 'https://goodcircles-production.up.railway.app']) {
      expect(o.has(bad)).toBe(false);
    }
  });
  it('lets only our own script files run in production', () => {
    expect(cspDirectives(true)['script-src']).toEqual(["'self'"]);
  });
});
