import type { CorsOptions } from 'cors';

/** The sites a browser may call this API from, besides the app itself. */
const SITES = ['https://goodcircles.org', 'https://www.goodcircles.org', 'https://app.goodcircles.org'];
const DEV   = ['http://localhost:3000', 'http://localhost:5173', 'http://localhost:3001', 'http://localhost:4321'];

export function allowedOrigins(env: NodeJS.ProcessEnv = process.env): Set<string> {
  const extra = [...(env.ALLOWED_ORIGINS ?? '').split(','), env.LANDING_URL ?? '']
    .map((s) => s.trim().replace(/\/+$/, ''))
    // The raw hosting address is retired: goodcircles.org is the only front door.
    .filter((s) => s && !s.endsWith('.up.railway.app'));
  return new Set([...SITES, ...(env.NODE_ENV === 'production' ? [] : DEV), ...extra]);
}

/**
 * Anyone not on the list simply gets no permission header, and the browser
 * withholds the reply from the page that asked. It is not an error, so it is
 * not thrown (that used to surface as a 500).
 *
 * `credentials: false` matters now that the session pass is a cookie: the app
 * is same-origin and does not need CORS at all, and the marketing site only
 * makes anonymous calls. So no other site, ours included, can use a visitor's
 * session.
 */
export function corsOptions(env: NodeJS.ProcessEnv = process.env): CorsOptions {
  const allowed = allowedOrigins(env);
  return {
    origin: (origin, cb) => cb(null, !!origin && allowed.has(origin)),
    credentials: false,
  };
}

/**
 * Scripts may come from this app and nowhere else: no inline code, no eval, no
 * other hosts. The production build needs none of those (Stripe is a redirect,
 * not an embedded script). Vite's dev server does, so development is looser.
 */
export function cspDirectives(isProd: boolean): Record<string, string[]> {
  return {
    'default-src': ["'self'"],
    'script-src': isProd ? ["'self'"] : ["'self'", "'unsafe-inline'", "'unsafe-eval'"],
    'script-src-attr': ["'none'"],
    // React sets style attributes at runtime, which needs this. Styles cannot run code.
    'style-src': ["'self'", "'unsafe-inline'"],
    // Merchants and affiliate listings may point at images hosted elsewhere.
    'img-src': ["'self'", 'data:', 'blob:', 'https:'],
    'font-src': ["'self'", 'data:'],
    'connect-src': isProd ? ["'self'"] : ["'self'", 'ws:', 'http://localhost:*'],
    'frame-src': ["'self'"],
    'frame-ancestors': ["'none'"],
    'form-action': ["'self'"],
    'base-uri': ["'self'"],
    'object-src': ["'none'"],
  };
}
