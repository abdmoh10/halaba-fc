/**
 * Lightweight isolate-level sliding-window rate limiter for Cloudflare Pages Functions & Express.
 * Zero Node-only dependencies; safe in Workers runtime.
 */

interface RateBucket {
  count: number;
  resetAt: number;
}

const MAX_RATE_BUCKETS = 2000;
const rateBuckets = new Map<string, RateBucket>();

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetAt: number;
  retryAfterSeconds: number;
}

export function getRequestClientIp(request: Request): string {
  const cfIp = request.headers.get('CF-Connecting-IP');
  if (cfIp && cfIp.trim()) return cfIp.trim().slice(0, 64);

  const xff = request.headers.get('X-Forwarded-For');
  if (xff && xff.trim()) {
    const first = xff.split(',')[0]?.trim();
    if (first) return first.slice(0, 64);
  }

  return 'local';
}

export function checkSlidingRateLimit(
  bucketKey: string,
  maxRequests: number,
  windowMs: number,
  now = Date.now()
): RateLimitResult {
  const existing = rateBuckets.get(bucketKey);

  if (!existing || now >= existing.resetAt) {
    if (rateBuckets.size >= MAX_RATE_BUCKETS) {
      // Evict expired entries first, then oldest entry if still full
      for (const [key, entry] of rateBuckets.entries()) {
        if (now >= entry.resetAt) {
          rateBuckets.delete(key);
        }
      }
      if (rateBuckets.size >= MAX_RATE_BUCKETS) {
        const oldestKey = rateBuckets.keys().next().value;
        if (oldestKey) rateBuckets.delete(oldestKey);
      }
    }

    const resetAt = now + windowMs;
    rateBuckets.set(bucketKey, { count: 1, resetAt });
    return {
      allowed: true,
      limit: maxRequests,
      remaining: Math.max(0, maxRequests - 1),
      resetAt,
      retryAfterSeconds: 0,
    };
  }

  if (existing.count >= maxRequests) {
    const retryAfterSeconds = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
    return {
      allowed: false,
      limit: maxRequests,
      remaining: 0,
      resetAt: existing.resetAt,
      retryAfterSeconds,
    };
  }

  existing.count += 1;
  return {
    allowed: true,
    limit: maxRequests,
    remaining: Math.max(0, maxRequests - existing.count),
    resetAt: existing.resetAt,
    retryAfterSeconds: 0,
  };
}

export function clearRateLimitBuckets(): void {
  rateBuckets.clear();
}

export function enforceApiRateLimit(
  request: Request,
  scope: string,
  maxRequests: number,
  windowMs: number,
  baseHeaders: Record<string, string>
): Response | null {
  const ip = getRequestClientIp(request);
  const result = checkSlidingRateLimit(`${scope}:${ip}`, maxRequests, windowMs);
  if (result.allowed) return null;

  return new Response(
    JSON.stringify({
      success: false,
      error: 'Too many requests. Please wait briefly and try again.',
      retryAfterSeconds: result.retryAfterSeconds,
    }),
    {
      status: 429,
      headers: {
        ...baseHeaders,
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'Retry-After': String(result.retryAfterSeconds),
      },
    }
  );
}
