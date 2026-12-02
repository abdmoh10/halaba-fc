/**
 * Cloudflare Pages Function: /api/club-badge
 * Same-origin allowlisted proxy for club crest images and server-side badge lookups.
 * Prevents upstream third-party image CDN hostnames from appearing in client requests or HTML.
 */

import { enforceApiRateLimit } from '../../cf-lib/rateLimit';
import { toProxiedBadgeUrl } from '../../cf-lib/sportsdb';

const BADGE_FILE_REGEX = /^[A-Za-z0-9_-]{1,120}\.(?:png|jpe?g|webp)$/i;

export async function onRequestOptions(): Promise<Response> {
  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Cache-Control': 'public, max-age=86400',
    },
  });
}

export async function onRequestGet(context: { request: Request }): Promise<Response> {
  const rateLimited = enforceApiRateLimit(context.request, 'club-badge-proxy', 120, 60_000, {
    'Access-Control-Allow-Origin': '*',
    'X-Content-Type-Options': 'nosniff',
  });
  if (rateLimited) return rateLimited;

  const url = new URL(context.request.url);
  const badgeFile = (url.searchParams.get('b') || '').trim();
  const teamQuery = (url.searchParams.get('team') || '').trim();
  const teamIdParam = (url.searchParams.get('id') || '').trim();

  // 1. Server-side team badge lookup (returns proxied local /api/club-badge?b=... path)
  if (teamQuery || teamIdParam) {
    const jsonHeaders = {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'public, max-age=86400, s-maxage=86400',
      'X-Content-Type-Options': 'nosniff',
    };

    try {
      let apiUrl: string;
      if (/^\d{1,16}$/.test(teamIdParam)) {
        apiUrl = `https://www.thesportsdb.com/api/v1/json/123/lookupteam.php?id=${encodeURIComponent(teamIdParam)}`;
      } else if (teamQuery.length >= 2 && teamQuery.length <= 80) {
        apiUrl = `https://www.thesportsdb.com/api/v1/json/123/searchteams.php?t=${encodeURIComponent(teamQuery)}`;
      } else {
        return new Response(JSON.stringify({ success: false, badgeUrl: null }), {
          status: 400,
          headers: jsonHeaders,
        });
      }

      const upstream = await fetch(apiUrl);
      if (!upstream.ok) {
        return new Response(JSON.stringify({ success: true, badgeUrl: null }), {
          status: 200,
          headers: jsonHeaders,
        });
      }

      const data = (await upstream.json()) as any;
      const teamObj = data?.teams?.[0];
      const rawBadge = teamObj?.strBadge || teamObj?.strTeamBadge || null;
      const proxiedBadge = toProxiedBadgeUrl(typeof rawBadge === 'string' ? rawBadge : null) || null;

      return new Response(JSON.stringify({ success: true, badgeUrl: proxiedBadge }), {
        status: 200,
        headers: jsonHeaders,
      });
    } catch {
      return new Response(JSON.stringify({ success: true, badgeUrl: null }), {
        status: 200,
        headers: jsonHeaders,
      });
    }
  }

  // 2. Allowlisted static badge file proxy (strict filename validation blocks SSRF/path traversal)
  if (!BADGE_FILE_REGEX.test(badgeFile)) {
    return new Response('Invalid badge identifier', {
      status: 400,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'no-store',
      },
    });
  }

  try {
    let upstreamRes = await fetch(`https://r2.thesportsdb.com/images/media/team/badge/${badgeFile}`);
    if (upstreamRes.status === 404) {
      upstreamRes = await fetch(`https://www.thesportsdb.com/images/media/team/badge/${badgeFile}`);
    }

    if (!upstreamRes.ok) {
      return new Response('Badge not found', {
        status: upstreamRes.status === 404 ? 404 : 502,
        headers: {
          'Content-Type': 'text/plain; charset=utf-8',
          'Access-Control-Allow-Origin': '*',
          'Cache-Control': 'public, max-age=300',
        },
      });
    }

    const contentType = (upstreamRes.headers.get('content-type') || '').toLowerCase();
    if (!contentType.startsWith('image/')) {
      return new Response('Invalid upstream image type', {
        status: 502,
        headers: {
          'Content-Type': 'text/plain; charset=utf-8',
          'Access-Control-Allow-Origin': '*',
          'Cache-Control': 'no-store',
        },
      });
    }

    return new Response(upstreamRes.body, {
      status: 200,
      headers: {
        'Content-Type': contentType,
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'public, max-age=2592000, stale-while-revalidate=604800',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch {
    return new Response('Failed to load badge', {
      status: 502,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'no-store',
      },
    });
  }
}

export const onRequest = onRequestGet;
