/**
 * Shared Cloudflare Edge Cache (caches.default) + ETag / 304 + Invalidation helpers.
 * Safe in Cloudflare Pages Workers runtime and Node.js test environments.
 */

export interface CacheStorageLike {
  default?: CacheLike;
}

export interface CacheLike {
  match: (request: Request | string) => Promise<Response | undefined>;
  put: (request: Request | string, response: Response) => Promise<void>;
  delete: (request: Request | string) => Promise<boolean>;
}

/**
 * Computes a deterministic 64-bit hex ETag without Node-only crypto dependencies.
 */
export function computeWeakETag(body: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < body.length; i++) {
    const ch = body.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= ch + ((h2 << 6) >>> 0) + (h2 >>> 2);
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  const hex1 = h1.toString(16).padStart(8, '0');
  const hex2 = h2.toString(16).padStart(8, '0');
  return `"${hex1}${hex2}-${body.length.toString(36)}"`;
}

function normalizeEtagValue(tag: string): string {
  return tag.trim().replace(/^W\//i, '');
}

export function isEtagMatch(ifNoneMatchHeader: string | null, currentEtag: string): boolean {
  if (!ifNoneMatchHeader || !currentEtag) return false;
  const trimmed = ifNoneMatchHeader.trim();
  if (trimmed === '*') return true;
  const normalizedTarget = normalizeEtagValue(currentEtag);
  return trimmed
    .split(',')
    .map((part) => normalizeEtagValue(part))
    .some((candidate) => candidate === normalizedTarget);
}

export function getEdgeCache(): CacheLike | null {
  try {
    const g = globalThis as unknown as { caches?: CacheStorageLike };
    if (g.caches && g.caches.default && typeof g.caches.default.match === 'function') {
      return g.caches.default;
    }
  } catch {
    // Ignore when Cache API is unavailable (e.g. plain Node scripts without mock)
  }
  return null;
}

export function buildCanonicalCacheRequest(requestUrl: string): Request {
  const url = new URL(requestUrl);
  // Sort query params canonically so equivalent query orders share one edge cache entry
  if (url.search) {
    const sorted = new URLSearchParams();
    const keys = Array.from(new Set(Array.from(url.searchParams.keys()))).sort();
    for (const key of keys) {
      const vals = url.searchParams.getAll(key);
      for (const val of vals) {
        sorted.append(key, val);
      }
    }
    const qs = sorted.toString();
    url.search = qs ? `?${qs}` : '';
  }
  return new Request(url.toString(), { method: 'GET' });
}

export interface EdgeCacheOptions {
  request: Request;
  cacheControl: string;
  bypassCache?: boolean;
  cacheKeyUrl?: string;
}

export interface EdgeCacheResult {
  response: Response;
  cacheStatus: 'HIT' | 'MISS' | '304' | 'BYPASS';
  etag?: string;
}

/**
 * Wraps a public JSON producer with Cloudflare Edge Cache + ETag / 304 Not Modified.
 * Only 200 OK JSON responses are stored in the Edge Cache.
 */
export async function withPublicEdgeCache(
  options: EdgeCacheOptions,
  producer: () => Promise<Response>
): Promise<EdgeCacheResult> {
  const { request, cacheControl, bypassCache = false, cacheKeyUrl } = options;
  const edgeCache = bypassCache ? null : getEdgeCache();
  const canonicalReq = buildCanonicalCacheRequest(cacheKeyUrl || request.url);
  const ifNoneMatch = request.headers.get('If-None-Match');

  if (edgeCache && !bypassCache) {
    try {
      const cached = await edgeCache.match(canonicalReq);
      if (cached && cached.status === 200) {
        const cachedEtag = cached.headers.get('ETag') || '';
        if (cachedEtag && isEtagMatch(ifNoneMatch, cachedEtag)) {
          const headers304 = new Headers(cached.headers);
          headers304.delete('Content-Length');
          headers304.set('Cache-Control', cacheControl);
          headers304.set('X-Cache', 'HIT');
          headers304.set('ETag', cachedEtag);
          return {
            response: new Response(null, { status: 304, headers: headers304 }),
            cacheStatus: '304',
            etag: cachedEtag,
          };
        }
        const hitHeaders = new Headers(cached.headers);
        hitHeaders.set('X-Cache', 'HIT');
        return {
          response: new Response(cached.body, { status: 200, headers: hitHeaders }),
          cacheStatus: 'HIT',
          etag: cachedEtag || undefined,
        };
      }
    } catch {
      // Fall through to origin producer on cache read failure
    }
  }

  const originResponse = await producer();
  if (originResponse.status !== 200) {
    return {
      response: originResponse,
      cacheStatus: 'BYPASS',
    };
  }

  const bodyText = await originResponse.text();
  const etag = originResponse.headers.get('ETag') || computeWeakETag(bodyText);

  const responseHeaders = new Headers(originResponse.headers);
  responseHeaders.set('Cache-Control', cacheControl);
  responseHeaders.set('ETag', etag);
  responseHeaders.set('X-Cache', bypassCache ? 'BYPASS' : 'MISS');

  if (edgeCache && !bypassCache) {
    try {
      const toStore = new Response(bodyText, { status: 200, headers: responseHeaders });
      await edgeCache.put(canonicalReq, toStore);
    } catch {
      // Never fail a request if edge cache write fails
    }
  }

  if (isEtagMatch(ifNoneMatch, etag)) {
    const headers304 = new Headers(responseHeaders);
    headers304.delete('Content-Length');
    headers304.set('X-Cache', '304');
    return {
      response: new Response(null, { status: 304, headers: headers304 }),
      cacheStatus: '304',
      etag,
    };
  }

  return {
    response: new Response(bodyText, { status: 200, headers: responseHeaders }),
    cacheStatus: bypassCache ? 'BYPASS' : 'MISS',
    etag,
  };
}

/**
 * Purges Cloudflare Edge Cache entries for the specified relative paths under the request's origin.
 */
export async function invalidateEdgeCachePaths(
  requestUrl: string,
  paths: readonly string[]
): Promise<number> {
  const edgeCache = getEdgeCache();
  if (!edgeCache || paths.length === 0) return 0;

  let origin: string;
  try {
    origin = new URL(requestUrl).origin;
  } catch {
    return 0;
  }

  const uniquePaths = Array.from(new Set(paths));
  const results = await Promise.all(
    uniquePaths.map(async (relPath) => {
      try {
        const fullUrl = relPath.startsWith('http') ? relPath : new URL(relPath, origin).toString();
        const canonicalReq = buildCanonicalCacheRequest(fullUrl);
        return await edgeCache.delete(canonicalReq);
      } catch {
        return false;
      }
    })
  );

  return results.filter(Boolean).length;
}
