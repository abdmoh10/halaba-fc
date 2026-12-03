/**
 * Cloudflare Pages Edge SEO Middleware
 *
 * Injects route-specific <title>, <meta name="description">, <meta name="robots">,
 * canonical URLs, OpenGraph/Twitter tags, Schema.org JSON-LD (SportsTeam, SportsEvent,
 * NewsArticle, Product, FAQPage), and live D1 crawler-readable semantic HTML into
 * public HTML responses — without changing client React behavior or breaking static assets.
 */

import { CloudflareEnv, ensureDb } from '../cf-lib/d1';
import {
  buildEdgeSeoOutput,
  loadEdgeClubSnapshot,
  resolveEdgeRoute,
  safeJsonLdStringify,
} from '../cf-lib/seo';

interface HTMLRewriterElement {
  setInnerContent(content: string, options?: { html?: boolean }): HTMLRewriterElement;
  setAttribute(name: string, value: string): HTMLRewriterElement;
  remove(): HTMLRewriterElement;
}

interface HTMLRewriterElementHandler {
  element?(element: HTMLRewriterElement): void | Promise<void>;
}

declare class HTMLRewriter {
  on(selector: string, handler: HTMLRewriterElementHandler): HTMLRewriter;
  transform(response: Response): Response;
}

interface MiddlewareContext {
  request: Request;
  env: CloudflareEnv & {
    ASSETS?: {
      fetch: (input: Request | string) => Promise<Response>;
    };
  };
  next: () => Promise<Response>;
}

const STATIC_EXT_REGEX =
  /\.(?:js|mjs|css|png|jpe?g|webp|gif|svg|ico|woff2?|ttf|eot|json|xml|txt|apk|zip|webmanifest|map)$/i;

function isNonHtmlAssetPath(pathname: string): boolean {
  const lower = pathname.toLowerCase();
  if (
    lower.startsWith('/api/') ||
    lower === '/api' ||
    lower.startsWith('/assets/') ||
    lower.startsWith('/images/') ||
    lower.startsWith('/data/') ||
    lower.startsWith('/ota/') ||
    lower === '/sw.js' ||
    lower.startsWith('/workbox-') ||
    lower === '/sitemap.xml' ||
    lower === '/robots.txt' ||
    lower === '/offline.html'
  ) {
    return true;
  }
  return STATIC_EXT_REGEX.test(lower);
}

export async function onRequest(context: MiddlewareContext): Promise<Response> {
  const { request, env } = context;

  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return context.next();
  }

  const url = new URL(request.url);
  if (isNonHtmlAssetPath(url.pathname)) {
    return context.next();
  }

  let response = await context.next();
  const { route, isKnownPublicRoute, isAdminRoute } = resolveEdgeRoute(url.pathname);

  // If Pages returned 404 on a clean SPA route, load /index.html asset as fallback
  if (response.status === 404 && (isKnownPublicRoute || isAdminRoute) && env.ASSETS?.fetch) {
    try {
      const indexUrl = new URL('/index.html', url.origin);
      const assetRes = await env.ASSETS.fetch(indexUrl.toString());
      if (assetRes.ok) {
        response = new Response(assetRes.body, {
          status: 200,
          headers: assetRes.headers,
        });
      }
    } catch {
      // Keep original response on asset fetch failure
    }
  }

  const contentType = response.headers.get('Content-Type') || '';
  if (!contentType.includes('text/html')) {
    return response;
  }

  try {
    const db = ensureDb(env);
    const snapshot = await loadEdgeClubSnapshot(db, {
      includeProducts: route === 'shop',
    });
    const seo = buildEdgeSeoOutput(route, isKnownPublicRoute, isAdminRoute, snapshot);

    const headers = new Headers(response.headers);
    if (isAdminRoute || !isKnownPublicRoute) {
      headers.set('X-Robots-Tag', 'noindex, nofollow');
      headers.set('Cache-Control', 'no-store');
    } else {
      headers.set('Cache-Control', 'public, max-age=0, s-maxage=60, stale-while-revalidate=180');
    }

    const baseResponse = new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });

    if (typeof HTMLRewriter === 'undefined') {
      return baseResponse;
    }

    const rewriter = new HTMLRewriter()
      .on('title', {
        element(el) {
          el.setInnerContent(seo.title);
        },
      })
      .on('meta[name="description"]', {
        element(el) {
          el.setAttribute('content', seo.description);
        },
      })
      .on('meta[name="robots"]', {
        element(el) {
          el.setAttribute('content', seo.robots);
        },
      })
      .on('link[rel="canonical"]', {
        element(el) {
          el.setAttribute('href', seo.canonicalUrl);
        },
      })
      .on('meta[property="og:title"]', {
        element(el) {
          el.setAttribute('content', seo.title);
        },
      })
      .on('meta[property="og:description"]', {
        element(el) {
          el.setAttribute('content', seo.description);
        },
      })
      .on('meta[property="og:type"]', {
        element(el) {
          el.setAttribute('content', seo.ogType);
        },
      })
      .on('meta[property="og:url"]', {
        element(el) {
          el.setAttribute('content', seo.canonicalUrl);
        },
      })
      .on('meta[property="og:image"]', {
        element(el) {
          el.setAttribute('content', seo.ogImage);
        },
      })
      .on('meta[name="twitter:title"]', {
        element(el) {
          el.setAttribute('content', seo.title);
        },
      })
      .on('meta[name="twitter:description"]', {
        element(el) {
          el.setAttribute('content', seo.description);
        },
      })
      .on('meta[name="twitter:image"]', {
        element(el) {
          el.setAttribute('content', seo.ogImage);
        },
      })
      .on('head > script[type="application/ld+json"]', {
        element(el) {
          if (seo.jsonLd) {
            el.setInnerContent(safeJsonLdStringify(seo.jsonLd), { html: true });
          } else {
            el.remove();
          }
        },
      });

    if (seo.prerenderHtml) {
      rewriter.on('div#root', {
        element(el) {
          el.setInnerContent(seo.prerenderHtml, { html: true });
        },
      });
    }

    return rewriter.transform(baseResponse);
  } catch {
    // Fail open: always serve the standard HTML response cleanly without crashing
    return response;
  }
}
