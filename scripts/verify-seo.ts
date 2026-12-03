/**
 * HALABA City FC — Comprehensive SEO Verification Suite
 * Tests static HTML meta tags, robots.txt, _headers, dynamic edge D1 SEO generation,
 * XSS-safe HTML/JSON-LD escaping, dynamic /sitemap.xml output, clean History API routing,
 * crawlable <a href> navigation links, and graceful D1 failure resilience.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  D1Database,
  D1PreparedStatement,
  D1Result,
} from '../cf-lib/d1';
import {
  applySeoToHtmlString,
  buildEdgeSeoOutput,
  escapeHtml,
  loadEdgeClubSnapshot,
  resolveEdgeRoute,
  safeJsonLdStringify,
} from '../cf-lib/seo';
import { onRequestGet as sitemapGet } from '../functions/sitemap.xml';
import { onRequest as edgeMiddleware } from '../functions/_middleware';

class SeoTestD1Database implements D1Database {
  sqlite: DatabaseSync;

  constructor() {
    this.sqlite = new DatabaseSync(':memory:');
    this.sqlite.exec(`
      CREATE TABLE matches (
        id TEXT PRIMARY KEY,
        competition TEXT,
        competition_name TEXT,
        match_date TEXT,
        kickoff_time TEXT,
        venue TEXT,
        home_team_json TEXT,
        away_team_json TEXT,
        status TEXT,
        score_json TEXT,
        round TEXT,
        updated_at TEXT
      );
      CREATE TABLE standings (
        id TEXT PRIMARY KEY,
        competition TEXT,
        season TEXT,
        position INTEGER,
        team_id TEXT,
        team_name TEXT,
        played INTEGER,
        won INTEGER,
        drawn INTEGER,
        lost INTEGER,
        goals_for INTEGER,
        goals_against INTEGER,
        goal_difference INTEGER,
        points INTEGER,
        is_halaba INTEGER,
        updated_at TEXT
      );
      CREATE TABLE news_articles (
        id TEXT PRIMARY KEY,
        title_json TEXT,
        summary_json TEXT,
        content_json TEXT,
        category TEXT,
        article_date TEXT,
        author TEXT,
        image_url TEXT,
        is_featured INTEGER,
        created_at TEXT,
        updated_at TEXT
      );
      CREATE TABLE products (
        id TEXT PRIMARY KEY,
        name_json TEXT,
        description_json TEXT,
        price REAL,
        image_url TEXT,
        in_stock INTEGER,
        updated_at TEXT
      );
      CREATE TABLE club_settings (
        id TEXT PRIMARY KEY,
        name TEXT,
        stadium_json TEXT,
        contact_json TEXT,
        socials_json TEXT,
        updated_at TEXT
      );
    `);

    this.sqlite.prepare(`
      INSERT INTO matches (id, competition, competition_name, match_date, kickoff_time, venue, home_team_json, away_team_json, status, score_json, round, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      'm-epl-rd8',
      'ETHIOPIAN_PREMIER_LEAGUE',
      'Ethiopian Premier League 2026/27 - Round 8',
      '2026-12-06',
      '15:30',
      'Addis Ababa Stadium',
      JSON.stringify({ id: 'saintgeorge', name: 'Saint George SC', isHalaba: false }),
      JSON.stringify({ id: 'halaba', name: 'Halaba Ketema', isHalaba: true }),
      'UPCOMING',
      null,
      'Round 8',
      '2026-12-03T08:00:00Z'
    );

    this.sqlite.prepare(`
      INSERT INTO standings (id, competition, season, position, team_id, team_name, played, won, drawn, lost, goals_for, goals_against, goal_difference, points, is_halaba, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      'ETHIOPIAN_PREMIER_LEAGUE::2026-2027::halaba',
      'ETHIOPIAN_PREMIER_LEAGUE',
      '2026-2027',
      9,
      'halaba',
      'Halaba Ketema (በርበሬዎቹ)',
      7,
      2,
      3,
      2,
      6,
      11,
      -5,
      9,
      1,
      '2026-12-02T12:00:00Z'
    );

    this.sqlite.prepare(`
      INSERT INTO news_articles (id, title_json, summary_json, content_json, category, article_date, author, image_url, is_featured, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      'n-test-1',
      JSON.stringify({ en: 'Berberewochu Prepare for Saint George Clash', am: 'በርበሬዎቹ ለቅዱስ ጊዮርጊስ ጨዋታ ተዘጋጁ', om: 'Qophii Tapha Qiddus Giyoorgis' }),
      JSON.stringify({ en: 'Training intensifies ahead of Round 8 in Addis Ababa <script>alert(1)</script>.', am: 'ዝግጅት ቀጥሏል', om: 'Qophiin itti fufe' }),
      JSON.stringify({ en: 'Full story', am: 'ሙሉ ዜና', om: 'Oduu guutuu' }),
      'CLUB_NEWS',
      '2026-12-03',
      'Club Media',
      '/images/halaba_stadium_hero.webp',
      1,
      '2026-12-03T09:00:00Z',
      '2026-12-03T09:00:00Z'
    );

    this.sqlite.prepare(`
      INSERT INTO products (id, name_json, description_json, price, image_url, in_stock, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      'shop-1',
      JSON.stringify({ en: 'Halaba City FC Home Jersey 2026/27', am: 'ዋና ማሊያ', om: 'Maaliyaa' }),
      JSON.stringify({ en: 'Official red Berberewochu home jersey.', am: 'ይፋዊ ማሊያ', om: 'Maaliyaa idilee' }),
      2450,
      '/images/halaba-crest-260.webp',
      1,
      '2026-12-01T10:00:00Z'
    );
  }

  prepare(query: string): D1PreparedStatement {
    const sqlite = this.sqlite;
    let bound: unknown[] = [];
    const stmt: D1PreparedStatement = {
      bind: (...values: unknown[]) => {
        bound = values;
        return stmt;
      },
      first: async <T = Record<string, unknown>>(colName?: string): Promise<T | null> => {
        const row = sqlite.prepare(query).get(...(bound as never[])) as Record<string, unknown> | undefined;
        if (!row) return null;
        if (colName) return (row[colName] as T) ?? null;
        return row as T;
      },
      run: async <T = Record<string, unknown>>(): Promise<D1Result<T>> => {
        sqlite.prepare(query).run(...(bound as never[]));
        return { success: true, results: [] };
      },
      all: async <T = Record<string, unknown>>(): Promise<D1Result<T>> => {
        const rows = sqlite.prepare(query).all(...(bound as never[])) as T[];
        return { success: true, results: rows };
      },
    };
    return stmt;
  }
}

async function runTests() {
  let passed = 0;
  let total = 0;
  const check = (cond: boolean, label: string) => {
    total++;
    assert.ok(cond, `Failed: ${label}`);
    passed++;
    console.log(`\x1b[32m[PASS]\x1b[0m ${label}`);
  };

  console.log('\n====================================================');
  console.log('HALABA CITY FC — COMPREHENSIVE SEO VERIFICATION');
  console.log('====================================================\n');

  // 1. Static SEO files
  const indexHtml = fs.readFileSync(path.resolve('index.html'), 'utf8');
  const robotsTxt = fs.readFileSync(path.resolve('public/robots.txt'), 'utf8');
  const headersTxt = fs.readFileSync(path.resolve('public/_headers'), 'utf8');
  const staticSitemap = fs.readFileSync(path.resolve('public/sitemap.xml'), 'utf8');

  check(
    indexHtml.includes('<title>Halaba City FC (Halaba Ketema) | Official Website — ሀላባ ከተማ እግርኳስ ክለብ</title>') &&
      indexHtml.includes('<meta name="robots" content="index, follow') &&
      indexHtml.includes('<link rel="canonical" href="https://halabacitysc.com/"') &&
      indexHtml.includes('https://halabacitysc.com/images/halaba_stadium_hero.webp') &&
      indexHtml.includes('"Halaba City FC Official Website"') &&
      indexHtml.includes('"Alaba Ketema"') &&
      indexHtml.includes('"Central Ethiopia Region"') &&
      indexHtml.includes('"0465560886 / 0979949740"') &&
      indexHtml.includes('"info@halabacitysc.com"') &&
      indexHtml.includes('"https://www.facebook.com/halabasportt/"') &&
      indexHtml.includes('SportsTeam') &&
      indexHtml.includes('ሀላባ ከተማ እግርኳስ ክለብ'),
    'index.html contains exact title, canonical, hero OG/Twitter image, Amharic keywords, and @graph WebSite + SportsTeam JSON-LD'
  );

  check(
    robotsTxt.includes('Allow: /') &&
      robotsTxt.includes('Disallow: /admin') &&
      robotsTxt.includes('Disallow: /api/') &&
      robotsTxt.includes('User-agent: Googlebot') &&
      robotsTxt.includes('User-agent: GPTBot') &&
      robotsTxt.includes('User-agent: OAI-SearchBot') &&
      robotsTxt.includes('User-agent: Google-Extended') &&
      robotsTxt.includes('User-agent: PerplexityBot') &&
      robotsTxt.includes('User-agent: ClaudeBot') &&
      robotsTxt.includes('Sitemap: https://halabacitysc.com/sitemap.xml'),
    'public/robots.txt explicitly allows search & AI discovery bots, protects /admin & /api/, and advertises sitemap.xml'
  );

  check(
    headersTxt.includes('/admin\n  X-Robots-Tag: noindex, nofollow') &&
      headersTxt.includes('/api/*\n  X-Robots-Tag: noindex, nofollow'),
    'public/_headers sets X-Robots-Tag: noindex, nofollow for /admin and /api/*'
  );

  check(
    staticSitemap.includes('https://halabacitysc.com/standings') &&
      !staticSitemap.includes('/admin') &&
      !staticSitemap.includes('<image:title>') &&
      !staticSitemap.includes('<image:caption>'),
    'public/sitemap.xml lists public club routes, excludes /admin, and omits deprecated image tags'
  );

  // 2. Clean route resolution
  check(resolveEdgeRoute('/').isKnownPublicRoute && resolveEdgeRoute('/').route === 'home', 'Root resolves to home');
  check(resolveEdgeRoute('/standings').isKnownPublicRoute && resolveEdgeRoute('/standings').route === 'standings', '/standings resolves cleanly');
  check(resolveEdgeRoute('/admin').isAdminRoute && !resolveEdgeRoute('/admin').isKnownPublicRoute, '/admin resolves as non-indexable admin route');
  check(!resolveEdgeRoute('/wp-admin').isKnownPublicRoute && !resolveEdgeRoute('/wp-admin').isAdminRoute, 'Unknown paths resolve as non-indexable soft-404 guard');

  // 3. Edge D1 snapshot + HTML/JSON-LD XSS escaping + SSR metadata output
  const db = new SeoTestD1Database();
  const snapshot = await loadEdgeClubSnapshot(db, { includeProducts: true });
  check(
    snapshot.nextMatch?.homeName === 'Saint George SC' &&
      snapshot.nextMatch?.date === '2026-12-06',
    'loadEdgeClubSnapshot reads live Saint George SC match from D1'
  );

  const homeSeo = buildEdgeSeoOutput('home', true, false, snapshot);
  const transformedHome = applySeoToHtmlString(indexHtml, homeSeo);
  check(
    transformedHome.includes('Saint George SC vs Halaba Ketema') &&
      transformedHome.includes('2026-12-06') &&
      !transformedHome.includes('<script>alert(1)</script>'),
    'Edge HTML output injects live D1 match & escapes embedded <script> XSS payloads'
  );

  const safeJsonEscaped = safeJsonLdStringify({ note: '</script><script>alert(1)</script>' });
  check(!safeJsonEscaped.includes('</script>'), 'safeJsonLdStringify escapes closing </script> sequences');
  check(escapeHtml('<img src=x onerror="1">') === '&lt;img src=x onerror=&quot;1&quot;&gt;', 'escapeHtml escapes quotes and angle brackets');

  const adminSeo = buildEdgeSeoOutput('admin', false, true, snapshot);
  const transformedAdmin = applySeoToHtmlString(indexHtml, adminSeo);
  check(
    transformedAdmin.includes('<meta name="robots" content="noindex, nofollow"') &&
      adminSeo.prerenderHtml === '',
    '/admin page rewrites robots to noindex, nofollow and skips public prerender HTML'
  );

  const shopSeo = buildEdgeSeoOutput('shop', true, false, snapshot);
  check(
    JSON.stringify(shopSeo.jsonLd).includes('"Product"') &&
      shopSeo.prerenderHtml.includes('2450 ETB'),
    '/shop route generates Schema.org Product offers and pricing summary'
  );

  // 4. Dynamic sitemap function
  const sitemapRes = await sitemapGet({
    request: new Request('https://halabacitysc.com/sitemap.xml'),
    env: { DB: db },
    params: {},
  });
  const sitemapBody = await sitemapRes.text();
  check(
    sitemapRes.status === 200 &&
      sitemapRes.headers.get('Content-Type')?.includes('application/xml') === true &&
      sitemapBody.includes('<lastmod>2026-12-03</lastmod>') &&
      sitemapBody.includes('https://halabacitysc.com/fixtures') &&
      sitemapBody.includes('<image:loc>https://halabacitysc.com/pwa-512x512.png</image:loc>') &&
      !sitemapBody.includes('<image:title>') &&
      !sitemapBody.includes('<image:caption>') &&
      !sitemapBody.includes('/admin'),
    'functions/sitemap.xml.ts generates valid Google-compliant XML sitemap without /admin or deprecated <image:title>'
  );

  // 5. Middleware pass-through & resilience when DB throws
  const brokenDb: D1Database = {
    prepare: () => {
      throw new Error('Simulated D1 limit reached');
    },
  };
  const mwAdminRes = await edgeMiddleware({
    request: new Request('https://halabacitysc.com/admin'),
    env: { DB: brokenDb },
    next: async () =>
      new Response(indexHtml, {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      }),
  });
  check(
    mwAdminRes.status === 200 &&
      mwAdminRes.headers.get('X-Robots-Tag') === 'noindex, nofollow',
    'functions/_middleware.ts remains resilient on simulated D1 error and sets noindex on /admin'
  );

  // 6. Client navigation & clean routing checks
  const navbarSrc = fs.readFileSync(path.resolve('src/components/Navbar.tsx'), 'utf8');
  const footerSrc = fs.readFileSync(path.resolve('src/components/Footer.tsx'), 'utf8');
  const homePageSrc = fs.readFileSync(path.resolve('src/pages/HomePage.tsx'), 'utf8');
  const clubContextSrc = fs.readFileSync(path.resolve('src/context/ClubContext.tsx'), 'utf8');

  check(
    navbarSrc.includes('href={getPageHref(item.id)}') &&
      footerSrc.includes("href={getPageHref('standings')}") &&
      footerSrc.includes('href="https://www.facebook.com/halabasportt/"') &&
      footerSrc.includes('rel="me noopener noreferrer"') &&
      homePageSrc.includes("href={getPageHref('fixtures')}") &&
      clubContextSrc.includes('history.pushState(') &&
      clubContextSrc.includes('applyPageSeoMetadata('),
    'Navbar, Footer, HomePage use crawlable <a href> links, bidirectional Facebook rel="me" verification, clean pushState, and dynamic SEO metadata'
  );

  console.log(`\nSUMMARY: ${passed} / ${total} SEO checks PASSED.\n`);
}

runTests().catch((err) => {
  console.error('SEO Verification Failed:', err);
  process.exit(1);
});
