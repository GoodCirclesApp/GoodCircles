import type { Request, Response } from 'express';

/**
 * The long-lived session pass lives in a cookie page scripts cannot read.
 *
 * It used to sit in localStorage, where any script running on the page could
 * copy it and use it from anywhere for a week. HttpOnly hides it from scripts;
 * SameSite=Strict stops other sites sending it; the path keeps it off every
 * request except the auth routes that need it.
 */
const NAME = 'gc_refresh';
const base = () => ({
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production',
  sameSite: 'strict' as const,
  path: '/api/auth',
});

export function setRefreshCookie(res: Response, token: string, maxAgeSeconds: number) {
  res.cookie(NAME, token, { ...base(), maxAge: maxAgeSeconds * 1000 });
}

export function clearRefreshCookie(res: Response) {
  res.clearCookie(NAME, base());
}

export function readRefreshCookie(req: Request): string | null {
  for (const part of (req.headers?.cookie ?? '').split(';')) {
    const at = part.indexOf('=');
    if (at > 0 && part.slice(0, at).trim() === NAME) return part.slice(at + 1).trim() || null;
  }
  return null;
}
