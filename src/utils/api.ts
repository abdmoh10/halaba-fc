const PRODUCTION_API_BASE_URL = 'https://halaba-fc.pages.dev';

/**
 * Resolves the Cloudflare Pages API origin depending on runtime environment:
 * - Explicit VITE_API_BASE_URL override if provided
 * - Capacitor Android / iOS WebView or GitHub Pages static mirror -> https://halaba-fc.pages.dev
 * - Cloudflare Pages / local preview / Vite dev server -> same-origin relative '/api/...'
 */
export function getApiBaseUrl(): string {
  const envUrl =
    typeof import.meta !== 'undefined' &&
    (import.meta as any).env &&
    typeof (import.meta as any).env.VITE_API_BASE_URL === 'string'
      ? (import.meta as any).env.VITE_API_BASE_URL.trim().replace(/\/+$/, '')
      : '';

  if (envUrl) {
    return envUrl;
  }

  if (typeof window === 'undefined' || !window.location) {
    return '';
  }

  const win = window as any;
  const isCapacitorNative = Boolean(
    win.Capacitor &&
      typeof win.Capacitor.isNativePlatform === 'function' &&
      win.Capacitor.isNativePlatform()
  );

  const protocol = window.location.protocol || '';
  const hostname = (window.location.hostname || '').toLowerCase();
  const port = window.location.port || '';

  // Capacitor Android uses androidScheme: 'https' -> https://localhost with empty port
  const isCapacitorHost =
    isCapacitorNative ||
    protocol === 'capacitor:' ||
    protocol === 'ionic:' ||
    protocol === 'file:' ||
    (hostname === 'localhost' && port === '');

  const isGitHubPages = hostname.endsWith('.github.io');

  if (isCapacitorHost || isGitHubPages) {
    return PRODUCTION_API_BASE_URL;
  }

  return '';
}

export function resolveApiUrl(path: string): string {
  if (/^https?:\/\//i.test(path)) {
    return path;
  }
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const base = getApiBaseUrl();
  return base ? `${base}${normalizedPath}` : normalizedPath;
}

export type ApiErrorKind = 'offline' | 'cors_or_network' | 'html_fallback' | 'http' | 'invalid_json';

export interface ApiFetchResult<T> {
  ok: boolean;
  status: number;
  data: T | null;
  etag?: string;
  notModified?: boolean;
  error?: string;
  isHtmlFallback?: boolean;
  isNetworkError?: boolean;
  isOffline?: boolean;
  isServiceLimited?: boolean;
  errorKind?: ApiErrorKind;
}

export function isQuotaOrServiceLimitError(status: number, message?: string): boolean {
  if (status === 402 || status === 429 || status === 500 || status === 502 || status === 503 || status === 504 || status === 529) {
    return true;
  }
  if (!message) return false;
  const lower = message.toLowerCase();
  return (
    lower.includes('quota') ||
    lower.includes('limit') ||
    lower.includes('exceeded') ||
    lower.includes('too many') ||
    lower.includes('rate') ||
    lower.includes('resource-exhausted') ||
    lower.includes('d1_error') ||
    lower.includes('unavailable') ||
    lower.includes('overloaded') ||
    lower.includes('capacity')
  );
}

export function isServiceLimitLikeResult(res: ApiFetchResult<unknown> | null | undefined): boolean {
  if (!res || res.ok) return false;
  return Boolean(
    res.isOffline ||
      res.isNetworkError ||
      res.isHtmlFallback ||
      res.isServiceLimited ||
      res.errorKind === 'invalid_json' ||
      isQuotaOrServiceLimitError(res.status, res.error)
  );
}

export function isFirestoreLimitError(error: unknown): boolean {
  if (!error) return false;
  const code = typeof (error as any)?.code === 'string' ? (error as any).code.toLowerCase() : '';
  const msg =
    error instanceof Error
      ? error.message.toLowerCase()
      : typeof (error as any)?.message === 'string'
      ? String((error as any).message).toLowerCase()
      : String(error).toLowerCase();
  return (
    code.includes('resource-exhausted') ||
    code.includes('unavailable') ||
    code.includes('deadline-exceeded') ||
    code.includes('aborted') ||
    code.includes('permission-denied') ||
    code.includes('failed-precondition') ||
    msg.includes('quota') ||
    msg.includes('limit') ||
    msg.includes('exceeded') ||
    msg.includes('resource-exhausted') ||
    msg.includes('resource exhausted') ||
    msg.includes('too many') ||
    msg.includes('unavailable') ||
    msg.includes('offline')
  );
}

export async function apiFetchJson<T = Record<string, unknown>>(
  path: string,
  init: RequestInit = {}
): Promise<ApiFetchResult<T>> {
  const url = resolveApiUrl(path);

  try {
    const headers = new Headers(init.headers || {});
    if (!headers.has('Accept')) {
      headers.set('Accept', 'application/json');
    }

    const method = (init.method || 'GET').toUpperCase();
    const res = await fetch(url, {
      cache: init.cache ?? (method === 'GET' ? 'default' : 'no-store'),
      ...init,
      headers,
    });

    const etag = res.headers.get('ETag') || undefined;

    if (res.status === 304) {
      return {
        ok: true,
        status: 304,
        notModified: true,
        data: null,
        etag,
      };
    }

    const contentType = (res.headers.get('content-type') || '').toLowerCase();

    // Local Vite dev server (server.ts SPA fallback) and Cloudflare quota/static mirrors return text/html
    if (!contentType.includes('application/json')) {
      return {
        ok: false,
        status: res.status,
        data: null,
        etag,
        error: `Non-JSON response (${res.status}) from ${path}`,
        isHtmlFallback: contentType.includes('text/html') || res.status === 200 || res.status === 404,
        isServiceLimited: true,
        errorKind: 'html_fallback',
      };
    }

    let parsed: any = null;
    try {
      parsed = await res.json();
    } catch {
      return {
        ok: false,
        status: res.status,
        data: null,
        etag,
        error: 'Invalid JSON response payload.',
        isServiceLimited: true,
        errorKind: 'invalid_json',
      };
    }

    if (!res.ok) {
      const serverErr =
        parsed && typeof parsed.error === 'string' && parsed.error
          ? parsed.error
          : `Request failed with HTTP ${res.status}`;
      return {
        ok: false,
        status: res.status,
        data: parsed as T,
        etag,
        error: serverErr,
        isServiceLimited: isQuotaOrServiceLimitError(res.status, serverErr),
        errorKind: 'http',
      };
    }

    return {
      ok: true,
      status: res.status,
      data: parsed as T,
      etag,
    };
  } catch (err: any) {
    const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
    return {
      ok: false,
      status: 0,
      data: null,
      error: isOffline
        ? 'You appear to be offline.'
        : err && err.message
        ? String(err.message)
        : 'CORS or network error reaching API.',
      isNetworkError: true,
      isOffline,
      isServiceLimited: true,
      errorKind: isOffline ? 'offline' : 'cors_or_network',
    };
  }
}

export async function getFirebaseAdminAuthHeaders(): Promise<Record<string, string>> {
  const { auth } = await import('../firebase');
  const currentUser = auth.currentUser;
  if (!currentUser) {
    throw new Error('Unauthorized: No active Firebase administrator session.');
  }
  const idToken = await currentUser.getIdToken();
  return {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${idToken}`,
  };
}

export async function adminApiFetchJson<T = Record<string, unknown>>(
  path: string,
  init: RequestInit = {}
): Promise<ApiFetchResult<T>> {
  let authHeaders: Record<string, string>;
  try {
    authHeaders = await getFirebaseAdminAuthHeaders();
  } catch (err: any) {
    const message = err && err.message ? String(err.message) : 'Unauthorized: No active Firebase administrator session.';
    return {
      ok: false,
      status: 401,
      data: null,
      error: message,
      isServiceLimited: isFirestoreLimitError(err),
      errorKind: 'http',
    };
  }

  const mergedHeaders = new Headers(init.headers || {});
  Object.keys(authHeaders).forEach((key) => {
    mergedHeaders.set(key, authHeaders[key]);
  });

  return apiFetchJson<T>(path, {
    ...init,
    headers: mergedHeaders,
  });
}
