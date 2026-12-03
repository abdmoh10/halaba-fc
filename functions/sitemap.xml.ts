/**
 * Dynamic XML Sitemap for HALABA City FC (https://halabacitysc.com/sitemap.xml)
 * Computes fresh <lastmod> timestamps from D1 matches, standings, news, products, and settings
 * with edge caching and graceful fallback when D1 is unavailable.
 */

import { PagesContext, ensureDb } from '../cf-lib/d1';
import { generateDynamicSitemapXml } from '../cf-lib/seo';

export async function onRequestGet(context: PagesContext): Promise<Response> {
  try {
    const db = ensureDb(context.env);
    const xml = await generateDynamicSitemapXml(db);

    return new Response(xml, {
      status: 200,
      headers: {
        'Content-Type': 'application/xml; charset=utf-8',
        'Cache-Control': 'public, max-age=1800, s-maxage=3600, stale-while-revalidate=86400',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch {
    const fallbackXml = await generateDynamicSitemapXml(null);
    return new Response(fallbackXml, {
      status: 200,
      headers: {
        'Content-Type': 'application/xml; charset=utf-8',
        'Cache-Control': 'public, max-age=300, must-revalidate',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  }
}
