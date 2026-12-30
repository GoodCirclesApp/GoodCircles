import jwt from 'jsonwebtoken';
import { requireSecret } from './secrets';

const JWT_SECRET = requireSecret('JWT_SECRET', 'default_secret');
// Refresh tokens fall back to JWT_SECRET if JWT_REFRESH_SECRET is unset, so only
// JWT_SECRET must be confirmed present in the production host. requireSecret still
// fails fast in production if neither is set.
const JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET
  ? requireSecret('JWT_REFRESH_SECRET', 'default_refresh_secret')
  : JWT_SECRET;

const ACCESS_SECONDS         = 15 * 60;
const MEMBER_REFRESH_SECONDS = 7 * 24 * 60 * 60;
/** An admin signs in again after this long, however active they have been. */
export const ADMIN_SESSION_SECONDS = 4 * 60 * 60;

export const isPlatformRole = (role: string) => role === 'PLATFORM' || role === 'PLATFORM_VIEWER';

/** Thrown when an admin session has used up its four hours. */
export class SessionExpired extends Error {}

/**
 * Members get a rolling seven days. Admins get four hours from the moment they
 * SIGNED IN: `sessionStart` is carried unchanged through every refresh, so
 * refreshing cannot extend it -- otherwise a stolen session could be renewed
 * forever and the limit would mean nothing.
 *
 * `mfa` is on admin tokens only and records whether the account has a second
 * factor. authenticateToken confines an admin without one to setting it up.
 *
 * HS256 is pinned on both sign and verify (compliance audit D3) to prevent
 * algorithm-confusion attacks (e.g. a forged token asserting alg:none).
 */
export const generateTokens = (
  user: { id: string; role: string; totpEnabledAt?: Date | null },
  sessionStart: number = Math.floor(Date.now() / 1000),
) => {
  const admin = isPlatformRole(user.role);
  const remaining = admin
    ? sessionStart + ADMIN_SESSION_SECONDS - Math.floor(Date.now() / 1000)
    : MEMBER_REFRESH_SECONDS;
  if (remaining <= 0) throw new SessionExpired('Admin session has ended');

  const accessToken = jwt.sign(
    { sub: user.id, role: user.role, ...(admin ? { mfa: !!user.totpEnabledAt } : {}) },
    JWT_SECRET,
    { expiresIn: Math.min(ACCESS_SECONDS, remaining), algorithm: 'HS256' }
  );

  const refreshToken = jwt.sign(
    { sub: user.id, sst: sessionStart },
    JWT_REFRESH_SECRET,
    { expiresIn: remaining, algorithm: 'HS256' }
  );

  return { accessToken, refreshToken, refreshMaxAgeSeconds: remaining };
};

export const verifyAccessToken = (token: string) => {
  return jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] });
};

export const verifyRefreshToken = (token: string) => {
  return jwt.verify(token, JWT_REFRESH_SECRET, { algorithms: ['HS256'] });
};
