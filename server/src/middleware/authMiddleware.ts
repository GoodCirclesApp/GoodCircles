import { Request, Response, NextFunction } from 'express';
import { verifyAccessToken, isPlatformRole } from '../utils/tokenUtils';

export interface AuthRequest extends Request {
  user?: {
    id: string;
    role: string;
    /**
     * OPTIONAL, AND IN PRACTICE ALWAYS UNDEFINED.
     *
     * The access token is signed with { sub, role } only -- see tokenUtils --
     * so nothing ever populates this. It was typed `string` until a live
     * Stripe call failed with "the Account must have a contact email", having
     * been handed `undefined` all the way from here. The decoded token is cast
     * to `any`, so the compiler could not catch it.
     *
     * Read the address from the database instead. Leaving this optional makes
     * the compiler force that choice rather than letting it slip through.
     */
    email?: string;
  };
}

/**
 * The only places an admin without a second factor may go: setting one up, and
 * the sign-in routes themselves.
 */
const openWithoutSecondFactor = (url: string) =>
  /^\/api\/(admin\/totp|auth)\//.test(url.split('?')[0]);

export const authenticateToken = (req: AuthRequest, res: Response, next: NextFunction) => {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];

  if (!token) {
    return res.status(401).json({ error: 'Access token required' });
  }

  let secondFactor = false;
  try {
    const decoded = verifyAccessToken(token) as any;
    secondFactor = decoded.mfa === true;
    req.user = {
      id: decoded.sub,
      role: decoded.role,
      email: decoded.email
    };
  } catch (err) {
    return res.status(403).json({ error: 'Invalid or expired token' });
  }

  // Every admin account needs a second factor, not just the ones that chose to.
  if (isPlatformRole(req.user!.role) && !secondFactor && !openWithoutSecondFactor(req.originalUrl ?? '')) {
    return res.status(403).json({
      error: 'Set up two-factor sign-in on this admin account to continue.',
      secondFactorRequired: true,
    });
  }
  next();
};

/** Optional authentication: attaches req.user when a VALID Bearer token is
 *  present; proceeds as an anonymous guest when the token is absent or
 *  invalid (a stale token in localStorage must not break guest-permitted
 *  actions like affiliate click tracking). Never use this to guard
 *  privileged routes — it never rejects. */
export const optionalAuthenticateToken = (req: AuthRequest, _res: Response, next: NextFunction) => {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];
  if (token) {
    try {
      const decoded = verifyAccessToken(token) as any;
      req.user = { id: decoded.sub, role: decoded.role, email: decoded.email };
    } catch {
      // invalid/expired token → treat as guest
    }
  }
  next();
};

export const authorizeRole = (roles: string[]) => {
  return (req: AuthRequest, res: Response, next: NextFunction) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return res.status(403).json({ error: 'Unauthorized access' });
    }
    next();
  };
};

export const blockViewOnly = (req: AuthRequest, res: Response, next: NextFunction) => {
  if (req.user?.role === 'PLATFORM_VIEWER') {
    return res.status(403).json({ error: 'View-only account. This action is not permitted.' });
  }
  next();
};
