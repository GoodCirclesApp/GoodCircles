

/** The server sometimes lists several problems. Shown raw that read "[object Object]". */
const readable = (e: unknown): string =>
  Array.isArray(e) ? e.map((x: any) => x?.message).filter(Boolean).join(' ') : typeof e === 'string' ? e : '';
/**
 * Good Circles API Client
 * Handles authenticated requests to the Express backend.
 */

const API_BASE_URL = '/api';

interface RequestOptions extends RequestInit {
  params?: Record<string, string | number | boolean | undefined>;
}

let isRefreshing = false;
let refreshQueue: Array<(token: string | null) => void> = [];

// Earlier versions kept the long-lived pass here, where page scripts could read
// it. It is an HttpOnly cookie now; clear any copy left on this device.
try { localStorage.removeItem('gc_refresh_token'); } catch { /* storage blocked */ }

async function tryRefreshToken(): Promise<string | null> {
  try {
    // The browser attaches the cookie itself; there is nothing to send.
    const res = await fetch(`${API_BASE_URL}/auth/refresh`, { method: 'POST', credentials: 'same-origin' });
    if (!res.ok) return null;
    const data = await res.json();
    if (!data.accessToken) return null;
    localStorage.setItem('gc_auth_token', data.accessToken);
    return data.accessToken;
  } catch {
    return null;
  }
}

async function request<T>(endpoint: string, options: RequestOptions = {}): Promise<T> {
  const { params, ...init } = options;

  let url = `${API_BASE_URL}${endpoint}`;
  if (params) {
    const searchParams = new URLSearchParams();
    Object.entries(params).forEach(([key, value]) => {
      if (value !== undefined) searchParams.append(key, String(value));
    });
    url += `?${searchParams.toString()}`;
  }

  const token = localStorage.getItem('gc_auth_token');
  const headers = new Headers(init.headers || {});

  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  // Only JSON bodies get the JSON content type. A raw binary body (an image file
  // being uploaded) carries its own type, and FormData must be left alone so the
  // browser can set its multipart boundary. Respect a caller-set type either way.
  const isRawBody =
    init.body instanceof FormData ||
    init.body instanceof Blob ||
    init.body instanceof ArrayBuffer ||
    ArrayBuffer.isView(init.body as any);
  if (init.body && !isRawBody && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const response = await fetch(url, { ...init, headers });

  if ((response.status === 401 || response.status === 403) &&
      endpoint !== '/auth/refresh' &&
      endpoint !== '/auth/login' &&
      endpoint !== '/auth/register') {
    let newToken: string | null = null;

    if (isRefreshing) {
      newToken = await new Promise<string | null>((resolve) => {
        refreshQueue.push(resolve);
      });
    } else {
      isRefreshing = true;
      newToken = await tryRefreshToken();
      refreshQueue.forEach((cb) => cb(newToken));
      refreshQueue = [];
      isRefreshing = false;
    }

    if (newToken) {
      headers.set('Authorization', `Bearer ${newToken}`);
      const retryResponse = await fetch(url, { ...init, headers });
      if (!retryResponse.ok) {
        const errorData = await retryResponse.json().catch(() => ({}));
        // Same shape as below, so a screen can tell WHY it was refused.
        throw Object.assign(
          new Error(readable(errorData.error) || `API Request failed with status ${retryResponse.status}`),
          { status: retryResponse.status, details: errorData },
        );
      }
      return retryResponse.json();
    }

    // Refresh failed — clear auth and redirect to login
    localStorage.removeItem('gc_auth_token');
    window.location.href = '/login';
    throw new Error('Session expired. Please log in again.');
  }

  if (!response.ok) {
    const errorData = await response.json().catch(() => ({}));
    const errMsg = Array.isArray(errorData.error)
      ? errorData.error.map((e: any) => e.message).join(', ')
      : errorData.error || `API Request failed with status ${response.status}`;
    // Carry the status and the rest of the body on the error. Callers that only
    // want a message still read err.message exactly as before; a caller that
    // needs a flag the server sent alongside it — totpRequired on a sign-in,
    // for one — can read it instead of matching on English text that any later
    // copy edit would break.
    throw Object.assign(new Error(errMsg), { status: response.status, details: errorData });
  }

  return response.json();
}

export const apiClient = {
  get: <T>(endpoint: string, params?: Record<string, any>): Promise<T> => {
    return request<T>(endpoint, { method: 'GET', params });
  },

  /**
   * Send a file as the raw request body, with its own Content-Type.
   * Goes through `request` so it inherits the Authorization header and the 401
   * refresh handling rather than reimplementing them.
   */
  postRaw: <T>(endpoint: string, file: Blob): Promise<T> => {
    return request<T>(endpoint, {
      method: 'POST',
      body: file,
      headers: { 'Content-Type': file.type || 'application/octet-stream' },
    });
  },

  post: <T>(endpoint: string, body: any): Promise<T> => {
    return request<T>(endpoint, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  put: <T>(endpoint: string, body: any): Promise<T> => {
    return request<T>(endpoint, {
      method: 'PUT',
      body: JSON.stringify(body),
    });
  },

  /**
   * Added 24 December 2026. Four call sites needed PATCH and apiClient had no
   * method for it, which is part of why they were still using raw fetch -- and
   * therefore had no token refresh.
   */
  patch: <T>(endpoint: string, body: any): Promise<T> => {
    return request<T>(endpoint, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  },

  delete: <T>(endpoint: string): Promise<T> => {
    return request<T>(endpoint, { method: 'DELETE' });
  },
};
