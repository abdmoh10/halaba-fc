/**
 * Edge SEO, Structured Data (JSON-LD), Sitemap, and Crawler Prerender Helpers
 * for HALABA City FC (ሀላባ ከተማ እግርኳስ ክለብ / በርበሬዎቹ).
 * Runs in Cloudflare Pages Workers runtime (no Node-only dependencies).
 */

import {
  D1Database,
  detectTableSchema,
  normalizeLocalizedText,
  safeJsonParse,
} from './d1';
import { BASE_EPL_STANDINGS } from './sportsdb';

export type EdgeSeoRoute =
  | 'home'
  | 'fixtures'
  | 'standings'
  | 'news'
  | 'membership'
  | 'shop'
  | 'about'
  | 'contact'
  | 'admin';

export const CANONICAL_ORIGIN = 'https://halabacitysc.com';
export const DEFAULT_SITE_LOGO = `${CANONICAL_ORIGIN}/pwa-512x512.png`;
export const DEFAULT_HERO_IMAGE = `${CANONICAL_ORIGIN}/images/halaba_stadium_hero.webp`;

export const PUBLIC_SEO_ROUTES: ReadonlyArray<{
  route: Exclude<EdgeSeoRoute, 'admin'>;
  path: string;
  changefreq: 'daily' | 'weekly' | 'monthly';
  priority: string;
}> = [
  { route: 'home', path: '/', changefreq: 'daily', priority: '1.0' },
  { route: 'standings', path: '/standings', changefreq: 'daily', priority: '0.9' },
  { route: 'fixtures', path: '/fixtures', changefreq: 'daily', priority: '0.9' },
  { route: 'news', path: '/news', changefreq: 'daily', priority: '0.8' },
  { route: 'membership', path: '/membership', changefreq: 'weekly', priority: '0.8' },
  { route: 'shop', path: '/shop', changefreq: 'weekly', priority: '0.7' },
  { route: 'about', path: '/about', changefreq: 'monthly', priority: '0.6' },
  { route: 'contact', path: '/contact', changefreq: 'monthly', priority: '0.6' },
];

const KNOWN_PUBLIC_ROUTE_SET = new Set<string>([
  'home',
  'fixtures',
  'standings',
  'news',
  'membership',
  'shop',
  'about',
  'contact',
]);

export function resolveEdgeRoute(pathname: string): {
  route: EdgeSeoRoute;
  isKnownPublicRoute: boolean;
  isAdminRoute: boolean;
} {
  const clean = pathname.replace(/^\/+|\/+$/g, '').toLowerCase();
  if (clean === '' || clean === 'home' || clean === 'index.html') {
    return { route: 'home', isKnownPublicRoute: true, isAdminRoute: false };
  }
  if (clean === 'admin') {
    return { route: 'admin', isKnownPublicRoute: false, isAdminRoute: true };
  }
  if (KNOWN_PUBLIC_ROUTE_SET.has(clean)) {
    return {
      route: clean as EdgeSeoRoute,
      isKnownPublicRoute: true,
      isAdminRoute: false,
    };
  }
  return { route: 'home', isKnownPublicRoute: false, isAdminRoute: false };
}

export function escapeHtml(input: unknown): string {
  const str = typeof input === 'string' ? input : String(input ?? '');
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Safely serializes structured data for embedding inside `<script type="application/ld+json">`.
 * Escapes HTML/script-closing characters so untrusted values can never break out of `<script>`.
 */
export function safeJsonLdStringify(data: unknown): string {
  return JSON.stringify(data)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

export interface EdgeMatchSnapshot {
  id: string;
  competitionName: string;
  date: string;
  kickoffTime: string;
  venue: string;
  homeName: string;
  awayName: string;
  homeIsHalaba: boolean;
  awayIsHalaba: boolean;
  status: string;
  score?: { home: number; away: number };
  round?: string;
}

export interface EdgeStandingSnapshot {
  position: number;
  teamId: string;
  teamName: string;
  played: number;
  won: number;
  drawn: number;
  lost: number;
  goalDifference: number;
  points: number;
  isHalaba: boolean;
}

export interface EdgeNewsSnapshot {
  id: string;
  titleEn: string;
  titleAm: string;
  summaryEn: string;
  date: string;
  author: string;
  imageUrl: string;
  category: string;
}

export interface EdgeProductSnapshot {
  id: string;
  nameEn: string;
  descriptionEn: string;
  price: number;
  imageUrl: string;
  inStock: boolean;
}

export interface EdgeClubSnapshot {
  clubName: string;
  stadiumName: string;
  city: string;
  region: string;
  phone: string;
  email: string;
  address: string;
  sameAs: string[];
  liveMatch: EdgeMatchSnapshot | null;
  nextMatch: EdgeMatchSnapshot | null;
  upcomingMatches: EdgeMatchSnapshot[];
  latestResult: EdgeMatchSnapshot | null;
  standings: EdgeStandingSnapshot[];
  halabaStanding: EdgeStandingSnapshot | null;
  news: EdgeNewsSnapshot[];
  products: EdgeProductSnapshot[];
  latestDates: {
    matches?: string;
    standings?: string;
    news?: string;
    products?: string;
    settings?: string;
  };
}

const FALLBACK_NEXT_MATCH: EdgeMatchSnapshot = {
  id: 'm-epl-rd8',
  competitionName: 'Ethiopian Premier League 2026/27 - Round 8',
  date: '2026-12-06',
  kickoffTime: '15:30',
  venue: 'Addis Ababa Stadium',
  homeName: 'Saint George SC',
  awayName: 'Halaba Ketema',
  homeIsHalaba: false,
  awayIsHalaba: true,
  status: 'UPCOMING',
  round: 'Round 8',
};

const FALLBACK_LATEST_RESULT: EdgeMatchSnapshot = {
  id: 'm-epl-rd7',
  competitionName: 'Ethiopian Premier League 2026/27 - Round 7',
  date: '2026-11-30',
  kickoffTime: '15:00',
  venue: 'Adama Science & Tech Stadium',
  homeName: 'Halaba Ketema',
  awayName: 'Sidama Coffee SC',
  homeIsHalaba: true,
  awayIsHalaba: false,
  status: 'FINISHED',
  score: { home: 1, away: 1 },
  round: 'Round 7',
};

const FALLBACK_STANDINGS: EdgeStandingSnapshot[] = BASE_EPL_STANDINGS.map((s, idx) => ({
  position: idx + 1,
  teamId: s.teamId,
  teamName: s.teamName,
  played: s.played,
  won: s.won,
  drawn: s.drawn,
  lost: s.lost,
  goalDifference: s.goalDifference,
  points: s.points,
  isHalaba: s.isHalaba,
}));

function toIsoDateOnly(raw?: unknown): string | undefined {
  if (typeof raw !== 'string' || !raw.trim()) return undefined;
  const match = raw.trim().match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : undefined;
}

function toAbsoluteUrl(raw?: string | null): string {
  if (!raw || typeof raw !== 'string') return DEFAULT_SITE_LOGO;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith('data:')) return DEFAULT_SITE_LOGO;
  if (trimmed.startsWith('https://') || trimmed.startsWith('http://')) return trimmed;
  if (trimmed.startsWith('./')) return `${CANONICAL_ORIGIN}/${trimmed.slice(2)}`;
  if (trimmed.startsWith('/')) return `${CANONICAL_ORIGIN}${trimmed}`;
  return DEFAULT_SITE_LOGO;
}

function isHalabaTeam(name: string, id: string, flag?: boolean): boolean {
  if (flag) return true;
  if (id === 'halaba') return true;
  return name.toLowerCase().includes('halaba');
}

export async function loadEdgeClubSnapshot(
  db: D1Database | null,
  options: { includeProducts?: boolean } = {}
): Promise<EdgeClubSnapshot> {
  const snapshot: EdgeClubSnapshot = {
    clubName: 'HALABA City FC',
    stadiumName: 'Halaba Stadium',
    city: 'Halaba Kulito',
    region: 'Central Ethiopia Regional State',
    phone: '+251 46 226 0192',
    email: 'info@halabacityfc.et',
    address: 'Halaba Stadium Sports Complex, Main Boulevard, Halaba Kulito, Ethiopia',
    sameAs: [
      'https://facebook.com/halabacityfc.official',
      'https://t.me/halabacityfc',
      'https://youtube.com/@halabacityfc',
      'https://x.com/halabacityfc',
    ],
    liveMatch: null,
    nextMatch: FALLBACK_NEXT_MATCH,
    upcomingMatches: [FALLBACK_NEXT_MATCH],
    latestResult: FALLBACK_LATEST_RESULT,
    standings: FALLBACK_STANDINGS,
    halabaStanding: FALLBACK_STANDINGS.find((s) => s.isHalaba) || null,
    news: [],
    products: [],
    latestDates: {},
  };

  if (!db) {
    return snapshot;
  }

  // 1. Matches
  try {
    const matchRes = await db
      .prepare(
        `SELECT id, competition_name, match_date, kickoff_time, venue, home_team_json,
                away_team_json, status, score_json, round, updated_at
         FROM matches
         ORDER BY match_date DESC
         LIMIT 30`
      )
      .all<Record<string, unknown>>();

    const rows = matchRes.results || [];
    const halabaMatches: EdgeMatchSnapshot[] = [];
    for (const row of rows) {
      const home = safeJsonParse<{ id?: string; name?: string; isHalaba?: boolean }>(
        row.home_team_json,
        { id: 'home', name: 'Home Team', isHalaba: false }
      );
      const away = safeJsonParse<{ id?: string; name?: string; isHalaba?: boolean }>(
        row.away_team_json,
        { id: 'away', name: 'Away Team', isHalaba: false }
      );
      const homeName = String(home.name || 'Home Team');
      const awayName = String(away.name || 'Away Team');
      const homeIsHalaba = isHalabaTeam(homeName, String(home.id || ''), home.isHalaba);
      const awayIsHalaba = isHalabaTeam(awayName, String(away.id || ''), away.isHalaba);
      if (!homeIsHalaba && !awayIsHalaba) continue;

      const parsedScore = safeJsonParse<{ home?: number; away?: number } | undefined>(
        row.score_json,
        undefined
      );
      const score =
        parsedScore &&
        typeof parsedScore.home === 'number' &&
        typeof parsedScore.away === 'number'
          ? { home: parsedScore.home, away: parsedScore.away }
          : undefined;

      halabaMatches.push({
        id: String(row.id || ''),
        competitionName: String(row.competition_name || 'Ethiopian Premier League'),
        date: String(row.match_date || ''),
        kickoffTime: String(row.kickoff_time || '15:00'),
        venue: String(row.venue || 'Halaba Stadium'),
        homeName,
        awayName,
        homeIsHalaba,
        awayIsHalaba,
        status: String(row.status || 'UPCOMING').toUpperCase(),
        ...(score ? { score } : {}),
        ...(row.round ? { round: String(row.round) } : {}),
      });

      const updatedDate = toIsoDateOnly(row.updated_at) || toIsoDateOnly(row.match_date);
      if (updatedDate && (!snapshot.latestDates.matches || updatedDate > snapshot.latestDates.matches)) {
        snapshot.latestDates.matches = updatedDate;
      }
    }

    if (halabaMatches.length > 0) {
      const live = halabaMatches.find((m) => m.status === 'LIVE') || null;
      const upcoming = halabaMatches
        .filter((m) => m.status === 'UPCOMING')
        .sort((a, b) => a.date.localeCompare(b.date));
      const finished = halabaMatches
        .filter((m) => m.status === 'FINISHED')
        .sort((a, b) => b.date.localeCompare(a.date));

      snapshot.liveMatch = live;
      if (upcoming.length > 0) {
        snapshot.upcomingMatches = upcoming;
        snapshot.nextMatch = upcoming[0];
      }
      if (finished.length > 0) {
        snapshot.latestResult = finished[0];
      }
    }
  } catch {
    // Graceful fallback to baseline match data
  }

  // 2. Standings
  try {
    const standingsRes = await db
      .prepare(
        `SELECT team_id, team_name, position, played, won, drawn, lost,
                goal_difference, points, is_halaba, updated_at
         FROM standings
         WHERE competition = 'ETHIOPIAN_PREMIER_LEAGUE' AND season = '2026-2027'
         ORDER BY points DESC, goal_difference DESC, goals_for DESC, position ASC
         LIMIT 18`
      )
      .all<Record<string, unknown>>();

    const rows = standingsRes.results || [];
    if (rows.length > 0) {
      snapshot.standings = rows.map((row, index) => {
        const teamId = String(row.team_id || '').trim();
        const teamName = String(row.team_name || 'Team');
        const isHalaba =
          teamId === 'halaba' ||
          Boolean(Number(row.is_halaba)) ||
          teamName.toLowerCase().includes('halaba');
        const updatedDate = toIsoDateOnly(row.updated_at);
        if (updatedDate && (!snapshot.latestDates.standings || updatedDate > snapshot.latestDates.standings)) {
          snapshot.latestDates.standings = updatedDate;
        }
        return {
          position: index + 1,
          teamId,
          teamName,
          played: Number(row.played) || 0,
          won: Number(row.won) || 0,
          drawn: Number(row.drawn) || 0,
          lost: Number(row.lost) || 0,
          goalDifference: Number(row.goal_difference) || 0,
          points: Number(row.points) || 0,
          isHalaba,
        };
      });
      snapshot.halabaStanding = snapshot.standings.find((s) => s.isHalaba) || snapshot.halabaStanding;
    }
  } catch {
    // Graceful fallback to baseline standings
  }

  // 3. News Articles
  try {
    const newsRes = await db
      .prepare(
        `SELECT id, title_json, summary_json, category, article_date, author, image_url, updated_at
         FROM news_articles
         WHERE id != 'n-hossana-summit-chase'
         ORDER BY article_date DESC, created_at DESC
         LIMIT 6`
      )
      .all<Record<string, unknown>>();

    const rows = newsRes.results || [];
    snapshot.news = rows.map((row) => {
      const title = normalizeLocalizedText(row.title_json, 'Club News Update');
      const summary = normalizeLocalizedText(row.summary_json, title.en);
      const updatedDate = toIsoDateOnly(row.updated_at) || toIsoDateOnly(row.article_date);
      if (updatedDate && (!snapshot.latestDates.news || updatedDate > snapshot.latestDates.news)) {
        snapshot.latestDates.news = updatedDate;
      }
      return {
        id: String(row.id || ''),
        titleEn: title.en,
        titleAm: title.am,
        summaryEn: summary.en,
        date: String(row.article_date || ''),
        author: String(row.author || 'HALABA City FC'),
        imageUrl: toAbsoluteUrl(typeof row.image_url === 'string' ? row.image_url : null),
        category: String(row.category || 'CLUB_NEWS'),
      };
    });
  } catch {
    // Graceful fallback
  }

  // 4. Club Settings
  try {
    const settingsRow = await db
      .prepare(
        `SELECT name, stadium_json, contact_json, socials_json, updated_at
         FROM club_settings
         WHERE id = 'club'
         LIMIT 1`
      )
      .first<Record<string, unknown>>();

    if (settingsRow) {
      if (typeof settingsRow.name === 'string' && settingsRow.name.trim()) {
        snapshot.clubName = settingsRow.name.trim();
      }
      const stadium = safeJsonParse<Record<string, unknown>>(settingsRow.stadium_json, {});
      if (typeof stadium.name === 'string' && stadium.name) snapshot.stadiumName = stadium.name;
      if (typeof stadium.city === 'string' && stadium.city) snapshot.city = stadium.city;
      if (typeof stadium.region === 'string' && stadium.region) snapshot.region = stadium.region;

      const contact = safeJsonParse<Record<string, unknown>>(settingsRow.contact_json, {});
      if (typeof contact.phone === 'string' && contact.phone) snapshot.phone = contact.phone;
      if (typeof contact.email === 'string' && contact.email) snapshot.email = contact.email;
      if (typeof contact.address === 'string' && contact.address) snapshot.address = contact.address;

      const socials = safeJsonParse<Record<string, unknown>>(settingsRow.socials_json, {});
      const socialUrls = ['facebook', 'telegram', 'youtube', 'twitter']
        .map((k) => socials[k])
        .filter((u): u is string => typeof u === 'string' && /^https?:\/\//i.test(u));
      if (socialUrls.length > 0) snapshot.sameAs = socialUrls;

      const updatedDate = toIsoDateOnly(settingsRow.updated_at);
      if (updatedDate) snapshot.latestDates.settings = updatedDate;
    }
  } catch {
    // Graceful fallback
  }

  // 5. Products (only fetched when needed for /shop or sitemap)
  if (options.includeProducts) {
    try {
      const schema = await detectTableSchema(db, 'products_schema', [
        'products',
        'shop_products',
        'shop_items',
        'merchandise',
      ]);
      if (schema.tableName) {
        const prodRes = await db
          .prepare(`SELECT * FROM "${schema.tableName}" LIMIT 8`)
          .all<Record<string, unknown>>();

        snapshot.products = (prodRes.results || []).map((row) => {
          const name = normalizeLocalizedText(row.name_json ?? row.name, 'Official Club Kit');
          const desc = normalizeLocalizedText(row.description_json ?? row.description, name.en);
          const updatedDate = toIsoDateOnly(row.updated_at);
          if (updatedDate && (!snapshot.latestDates.products || updatedDate > snapshot.latestDates.products)) {
            snapshot.latestDates.products = updatedDate;
          }
          return {
            id: String(row.id || ''),
            nameEn: name.en,
            descriptionEn: desc.en,
            price: Number(row.price) || 0,
            imageUrl: toAbsoluteUrl(String(row.image_url ?? row.imageUrl ?? '')),
            inStock: row.in_stock === undefined ? true : Boolean(Number(row.in_stock)),
          };
        });
      }
    } catch {
      // Graceful fallback
    }
  }

  return snapshot;
}

export interface EdgeSeoOutput {
  title: string;
  description: string;
  robots: string;
  canonicalUrl: string;
  ogType: string;
  ogImage: string;
  jsonLd: Record<string, unknown> | null;
  prerenderHtml: string;
}

function matchToSportsEventJsonLd(m: EdgeMatchSnapshot): Record<string, unknown> {
  const cleanTime = /^\d{2}:\d{2}$/.test(m.kickoffTime) ? `${m.kickoffTime}:00` : '15:00:00';
  const startDate = /^\d{4}-\d{2}-\d{2}$/.test(m.date) ? `${m.date}T${cleanTime}+03:00` : undefined;
  return {
    '@type': 'SportsEvent',
    name: `${m.homeName} vs ${m.awayName} — ${m.competitionName}`,
    sport: 'Football',
    ...(startDate ? { startDate } : {}),
    eventStatus:
      m.status === 'POSTPONED'
        ? 'https://schema.org/EventPostponed'
        : 'https://schema.org/EventScheduled',
    eventAttendanceMode: 'https://schema.org/OfflineEventAttendanceMode',
    url: `${CANONICAL_ORIGIN}/fixtures`,
    location: {
      '@type': 'Place',
      name: m.venue || 'Halaba Stadium',
      address: {
        '@type': 'PostalAddress',
        addressLocality: 'Halaba Kulito',
        addressCountry: 'ET',
      },
    },
    homeTeam: { '@type': 'SportsTeam', name: m.homeName },
    awayTeam: { '@type': 'SportsTeam', name: m.awayName },
    organizer: {
      '@type': 'SportsOrganization',
      name: 'Ethiopian Premier League',
    },
  };
}

export function buildEdgeSeoOutput(
  route: EdgeSeoRoute,
  isKnownPublicRoute: boolean,
  isAdminRoute: boolean,
  snapshot: EdgeClubSnapshot
): EdgeSeoOutput {
  const canonicalUrl =
    route === 'home' || isAdminRoute || !isKnownPublicRoute
      ? `${CANONICAL_ORIGIN}/`
      : `${CANONICAL_ORIGIN}/${route}`;

  const robots =
    isAdminRoute || !isKnownPublicRoute
      ? 'noindex, nofollow'
      : 'index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1';

  const featuredMatch = snapshot.liveMatch || snapshot.nextMatch;
  const halabaPos = snapshot.halabaStanding;

  const routeMetaMap: Record<EdgeSeoRoute, { title: string; description: string; breadcrumb: string }> = {
    home: {
      title: 'HALABA City FC | ሀላባ ከተማ እግርኳስ ክለብ — Official Website',
      description: featuredMatch
        ? `Official HALABA City FC (ሀላባ ከተማ / በርበሬዎቹ) site. Next match: ${featuredMatch.homeName} vs ${featuredMatch.awayName} (${featuredMatch.date}), EPL table, news & kits.`
        : 'Official site of HALABA City FC (ሀላባ ከተማ / በርበሬዎቹ). Live Ethiopian Premier League fixtures, standings (ደረጃ), news, kits & fan membership.',
      breadcrumb: 'Home',
    },
    fixtures: {
      title: 'Fixtures & Live Results | HALABA City FC (ሀላባ ከተማ)',
      description: featuredMatch
        ? `Follow HALABA City FC fixtures & live EPL scores. ${featuredMatch.status === 'LIVE' ? 'LIVE NOW:' : 'Next:'} ${featuredMatch.homeName} vs ${featuredMatch.awayName} on ${featuredMatch.date} (${featuredMatch.kickoffTime} EAT).`
        : 'Follow HALABA City FC (Halaba Ketema) upcoming Ethiopian Premier League fixtures, kickoff times (EAT), venues, and live match scores.',
      breadcrumb: 'Fixtures & Results',
    },
    standings: {
      title: 'Ethiopian Premier League Standings (ደረጃ) | HALABA City FC',
      description: halabaPos
        ? `Ethiopian Premier League 2026/27 table: HALABA City FC (ሀላባ ከተማ) sits #${halabaPos.position} with ${halabaPos.points} pts (${halabaPos.played} played, ${halabaPos.won}W-${halabaPos.drawn}D-${halabaPos.lost}L).`
        : 'Live Ethiopian Premier League table showing HALABA City FC (ሀላባ ከተማ) points, wins, goal difference, and all 18 league clubs.',
      breadcrumb: 'Standings',
    },
    news: {
      title: 'Club News & Match Reports (ዜናዎች) | HALABA City FC',
      description:
        'Read official HALABA City FC (በርበሬዎቹ) announcements, Ethiopian Premier League match reports, transfer news, and interviews.',
      breadcrumb: 'News',
    },
    membership: {
      title: 'Official Supporter Membership (አባልነት) | HALABA City FC',
      description:
        'Register for official HALABA City FC (በርበሬዎቹ) fan membership in minutes. Get your digital QR ID card and support the club.',
      breadcrumb: 'Membership',
    },
    shop: {
      title: 'Official Club Shop & Kits (የክለብ ሱቅ) | HALABA City FC',
      description:
        'Shop official HALABA City FC home and away jerseys, Berberewochu scarves, and authentic fan gear with secure ETB checkout.',
      breadcrumb: 'Club Shop',
    },
    about: {
      title: 'Squad, Staff & History Since 1966 | HALABA City FC',
      description:
        'Explore the HALABA City FC first-team squad, coaching staff, Halaba Stadium details, official sponsors, and club history since 1966.',
      breadcrumb: 'About & Squad',
    },
    contact: {
      title: 'Contact Club Office & Press (ያግኙን) | HALABA City FC',
      description:
        'Contact HALABA City FC administration, media desk, and Halaba Stadium ticket office in Halaba Kulito, Central Ethiopia.',
      breadcrumb: 'Contact',
    },
    admin: {
      title: 'Club Admin Portal | HALABA City FC',
      description: 'Authorized administration portal for HALABA City FC officials.',
      breadcrumb: 'Admin',
    },
  };

  const selectedMeta = routeMetaMap[route] || routeMetaMap.home;

  if (isAdminRoute) {
    return {
      title: selectedMeta.title,
      description: selectedMeta.description,
      robots: 'noindex, nofollow',
      canonicalUrl: `${CANONICAL_ORIGIN}/`,
      ogType: 'website',
      ogImage: DEFAULT_SITE_LOGO,
      jsonLd: null,
      prerenderHtml: '',
    };
  }

  const graph: Array<Record<string, unknown>> = [
    {
      '@type': 'SportsTeam',
      '@id': `${CANONICAL_ORIGIN}/#team`,
      name: snapshot.clubName,
      alternateName: [
        'ሀላባ ከተማ እግርኳስ ክለብ',
        'ሀላባ ከተማ እግር ኳስ ክለብ',
        'ሀላባ ከተማ',
        'በርበሬዎቹ',
        'Berberewochu',
        'Halaba Ketema FC',
        'Halaba City SC',
        'Kilabii Kubbaa Miilaa Magaalaa Halaabaa',
      ],
      sport: 'Football',
      url: `${CANONICAL_ORIGIN}/`,
      foundingDate: '1966',
      memberOf: {
        '@type': 'SportsOrganization',
        name: 'Ethiopian Premier League',
      },
      logo: {
        '@type': 'ImageObject',
        url: DEFAULT_SITE_LOGO,
        width: 512,
        height: 512,
      },
      image: DEFAULT_HERO_IMAGE,
      location: {
        '@type': 'StadiumOrArena',
        name: snapshot.stadiumName,
        address: {
          '@type': 'PostalAddress',
          addressLocality: snapshot.city,
          addressRegion: snapshot.region,
          addressCountry: 'ET',
        },
      },
      sameAs: snapshot.sameAs,
    },
    {
      '@type': 'WebSite',
      '@id': `${CANONICAL_ORIGIN}/#website`,
      name: 'HALABA City FC',
      alternateName: ['ሀላባ ከተማ እግርኳስ ክለብ', 'በርበሬዎቹ'],
      inLanguage: ['en', 'am', 'om'],
      url: `${CANONICAL_ORIGIN}/`,
      publisher: { '@id': `${CANONICAL_ORIGIN}/#team` },
    },
    {
      '@type': 'BreadcrumbList',
      itemListElement: [
        {
          '@type': 'ListItem',
          position: 1,
          name: 'Home',
          item: `${CANONICAL_ORIGIN}/`,
        },
        ...(route !== 'home' && isKnownPublicRoute
          ? [
              {
                '@type': 'ListItem',
                position: 2,
                name: selectedMeta.breadcrumb,
                item: canonicalUrl,
              },
            ]
          : []),
      ],
    },
  ];

  if (route === 'home' || route === 'fixtures') {
    const events = [
      ...(snapshot.liveMatch ? [snapshot.liveMatch] : []),
      ...snapshot.upcomingMatches.slice(0, route === 'fixtures' ? 5 : 2),
    ];
    for (const m of events) {
      graph.push(matchToSportsEventJsonLd(m));
    }
  }

  if ((route === 'home' || route === 'news') && snapshot.news.length > 0) {
    graph.push({
      '@type': 'ItemList',
      name: 'Latest HALABA City FC News',
      itemListElement: snapshot.news.slice(0, 6).map((n, idx) => ({
        '@type': 'ListItem',
        position: idx + 1,
        item: {
          '@type': 'NewsArticle',
          headline: n.titleEn,
          description: n.summaryEn,
          datePublished: n.date,
          image: n.imageUrl,
          author: { '@type': 'Organization', name: n.author },
          publisher: { '@id': `${CANONICAL_ORIGIN}/#team` },
        },
      })),
    });
  }

  if (route === 'shop' && snapshot.products.length > 0) {
    graph.push({
      '@type': 'ItemList',
      name: 'HALABA City FC Official Merchandise',
      itemListElement: snapshot.products.map((p, idx) => ({
        '@type': 'ListItem',
        position: idx + 1,
        item: {
          '@type': 'Product',
          name: p.nameEn,
          description: p.descriptionEn,
          image: p.imageUrl,
          brand: { '@type': 'Brand', name: 'HALABA City FC' },
          offers: {
            '@type': 'Offer',
            priceCurrency: 'ETB',
            price: String(p.price),
            availability: p.inStock
              ? 'https://schema.org/InStock'
              : 'https://schema.org/OutOfStock',
            url: `${CANONICAL_ORIGIN}/shop`,
          },
        },
      })),
    });
  }

  if (route === 'membership') {
    graph.push({
      '@type': 'FAQPage',
      mainEntity: [
        {
          '@type': 'Question',
          name: 'How do I become an official HALABA City FC (Berberewochu) supporter member?',
          acceptedAnswer: {
            '@type': 'Answer',
            text: 'Complete the official membership registration form on halabacitysc.com/membership, select a supporter tier, and complete your Chapa payment to receive an instant digital QR ID card.',
          },
        },
        {
          '@type': 'Question',
          name: 'የሀላባ ከተማ እግርኳስ ክለብ (በርበሬዎቹ) ይፋዊ ደጋፊ አባልነት እንዴት መመዝገብ እችላለሁ?',
          acceptedAnswer: {
            '@type': 'Answer',
            text: 'በhalabacitysc.com/membership ገጽ ላይ የምዝገባ ቅጹን በመሙላትና የአባልነት ደረጃዎን በቻፓ ክፍያ በማረጋገጥ ወዲያውኑ ዲጂታል QR መታወቂያ ማግኘት ይችላሉ።',
          },
        },
      ],
    });
  }

  if (route === 'contact') {
    graph.push({
      '@type': 'ContactPage',
      '@id': `${CANONICAL_ORIGIN}/contact#webpage`,
      url: `${CANONICAL_ORIGIN}/contact`,
      name: selectedMeta.title,
      mainEntity: {
        '@type': 'SportsOrganization',
        name: snapshot.clubName,
        telephone: snapshot.phone,
        email: snapshot.email,
        address: {
          '@type': 'PostalAddress',
          streetAddress: snapshot.address,
          addressLocality: snapshot.city,
          addressCountry: 'ET',
        },
      },
    });
  }

  // Semantic crawler-friendly HTML rendered inside <div id="root"> before React mounts
  const topStandingsRows = snapshot.standings
    .slice(0, route === 'standings' ? 18 : 6)
    .map(
      (s) =>
        `<tr><td>${s.position}</td><td>${escapeHtml(s.teamName)}</td><td>${s.played}</td><td>${s.won}</td><td>${s.drawn}</td><td>${s.lost}</td><td>${s.goalDifference}</td><td><strong>${s.points}</strong></td></tr>`
    )
    .join('');

  const matchHeadline = featuredMatch
    ? `${escapeHtml(featuredMatch.homeName)} vs ${escapeHtml(featuredMatch.awayName)} on ${escapeHtml(featuredMatch.date)} at ${escapeHtml(featuredMatch.kickoffTime)} EAT (${escapeHtml(featuredMatch.venue)})`
    : 'Ethiopian Premier League 2026/27 Fixtures';

  const latestScoreline = snapshot.latestResult
    ? `${escapeHtml(snapshot.latestResult.homeName)} ${snapshot.latestResult.score?.home ?? 0} - ${snapshot.latestResult.score?.away ?? 0} ${escapeHtml(snapshot.latestResult.awayName)} (${escapeHtml(snapshot.latestResult.date)})`
    : '';

  const newsHtml = snapshot.news
    .slice(0, 5)
    .map(
      (n) =>
        `<li><article><h3>${escapeHtml(n.titleEn)}</h3><p>${escapeHtml(n.summaryEn)}</p><time datetime="${escapeHtml(n.date)}">${escapeHtml(n.date)}</time></article></li>`
    )
    .join('');

  const productsHtml =
    route === 'shop' && snapshot.products.length > 0
      ? `<section><h2>Official HALABA City FC Merchandise</h2><ul>${snapshot.products
          .map(
            (p) =>
              `<li><h3>${escapeHtml(p.nameEn)}</h3><p>${escapeHtml(p.descriptionEn)} — <strong>${escapeHtml(String(p.price))} ETB</strong></p></li>`
          )
          .join('')}</ul></section>`
      : '';

  const navHtml = PUBLIC_SEO_ROUTES.map(
    (item) => `<a href="${escapeHtml(item.path)}" class="text-neutral-200 hover:text-white underline">${escapeHtml(item.route === 'home' ? 'Home' : item.route.charAt(0).toUpperCase() + item.route.slice(1))}</a>`
  ).join(' ');

  const prerenderHtml = `
<div class="min-h-screen bg-neutral-950 text-neutral-100 p-6 max-w-5xl mx-auto space-y-6">
  <header class="border-b border-neutral-800 pb-4">
    <p class="text-xs uppercase tracking-widest text-red-400 font-bold">HALABA City FC • ሀላባ ከተማ እግርኳስ ክለብ • በርበሬዎቹ</p>
    <nav aria-label="Primary Navigation" class="flex flex-wrap gap-4 mt-2 text-sm">${navHtml}</nav>
  </header>
  <main class="space-y-6">
    <section>
      <h1 class="text-3xl font-black text-white">${escapeHtml(selectedMeta.title)}</h1>
      <p class="text-neutral-300 mt-2">${escapeHtml(selectedMeta.description)}</p>
    </section>
    <section>
      <h2 class="text-xl font-bold text-white">${featuredMatch?.status === 'LIVE' ? 'Live Match' : 'Next Halaba City FC Match'}</h2>
      <p class="text-neutral-300">${matchHeadline}</p>
      ${latestScoreline ? `<p class="text-neutral-400 mt-1">Latest Result: ${latestScoreline}</p>` : ''}
    </section>
    <section>
      <h2 class="text-xl font-bold text-white">Ethiopian Premier League 2026/27 Standings</h2>
      <table>
        <thead><tr><th>Pos</th><th>Club</th><th>P</th><th>W</th><th>D</th><th>L</th><th>GD</th><th>Pts</th></tr></thead>
        <tbody>${topStandingsRows}</tbody>
      </table>
    </section>
    ${newsHtml ? `<section><h2>Latest Club News &amp; Updates</h2><ul>${newsHtml}</ul></section>` : ''}
    ${productsHtml}
    <footer class="border-t border-neutral-800 pt-4 text-xs text-neutral-400">
      <p>${escapeHtml(snapshot.clubName)} — ${escapeHtml(snapshot.stadiumName)}, ${escapeHtml(snapshot.city)}, Ethiopia • ${escapeHtml(snapshot.phone)} • ${escapeHtml(snapshot.email)}</p>
    </footer>
  </main>
</div>`.trim();

  return {
    title: selectedMeta.title,
    description: selectedMeta.description,
    robots,
    canonicalUrl,
    ogType: 'website',
    ogImage: DEFAULT_SITE_LOGO,
    jsonLd: {
      '@context': 'https://schema.org',
      '@graph': graph,
    },
    prerenderHtml,
  };
}

/**
 * Pure TypeScript fallback HTML transformer (used for local Node/Express SSR & automated SEO testing
 * when Cloudflare's global `HTMLRewriter` API is not present).
 */
export function applySeoToHtmlString(html: string, seo: EdgeSeoOutput): string {
  let out = html;
  const escapedTitle = escapeHtml(seo.title);
  const escapedDesc = escapeHtml(seo.description);
  const escapedRobots = escapeHtml(seo.robots);
  const escapedCanonical = escapeHtml(seo.canonicalUrl);
  const escapedOgType = escapeHtml(seo.ogType);
  const escapedOgImage = escapeHtml(seo.ogImage);

  out = out.replace(/<title>[\s\S]*?<\/title>/i, `<title>${escapedTitle}</title>`);
  out = out.replace(
    /(<meta\s+name="description"\s+content=")[^"]*(")/i,
    `$1${escapedDesc}$2`
  );
  if (/<meta\s+name="robots"/i.test(out)) {
    out = out.replace(/(<meta\s+name="robots"\s+content=")[^"]*(")/i, `$1${escapedRobots}$2`);
  } else {
    out = out.replace('</head>', `  <meta name="robots" content="${escapedRobots}" />\n  </head>`);
  }
  out = out.replace(
    /(<link\s+rel="canonical"\s+href=")[^"]*(")/i,
    `$1${escapedCanonical}$2`
  );
  out = out.replace(/(<meta\s+property="og:title"\s+content=")[^"]*(")/i, `$1${escapedTitle}$2`);
  out = out.replace(/(<meta\s+property="og:description"\s+content=")[^"]*(")/i, `$1${escapedDesc}$2`);
  out = out.replace(/(<meta\s+property="og:type"\s+content=")[^"]*(")/i, `$1${escapedOgType}$2`);
  out = out.replace(/(<meta\s+property="og:url"\s+content=")[^"]*(")/i, `$1${escapedCanonical}$2`);
  out = out.replace(/(<meta\s+property="og:image"\s+content=")[^"]*(")/i, `$1${escapedOgImage}$2`);
  out = out.replace(/(<meta\s+name="twitter:title"\s+content=")[^"]*(")/i, `$1${escapedTitle}$2`);
  out = out.replace(/(<meta\s+name="twitter:description"\s+content=")[^"]*(")/i, `$1${escapedDesc}$2`);
  out = out.replace(/(<meta\s+name="twitter:image"\s+content=")[^"]*(")/i, `$1${escapedOgImage}$2`);

  if (seo.jsonLd) {
    const safeJsonLd = safeJsonLdStringify(seo.jsonLd);
    out = out.replace(
      /<script\s+type="application\/ld\+json">[\s\S]*?<\/script>/i,
      `<script type="application/ld+json">${safeJsonLd}</script>`
    );
  } else {
    out = out.replace(/<script\s+type="application\/ld\+json">[\s\S]*?<\/script>/i, '');
  }

  if (seo.prerenderHtml) {
    out = out.replace(/<div\s+id="root"><\/div>/i, `<div id="root">${seo.prerenderHtml}</div>`);
  }

  return out;
}

export async function generateDynamicSitemapXml(db: D1Database | null): Promise<string> {
  const snapshot = await loadEdgeClubSnapshot(db, { includeProducts: true });
  const todayIso = new Date().toISOString().slice(0, 10);

  const routeLastMod: Record<Exclude<EdgeSeoRoute, 'admin'>, string> = {
    home:
      [
        snapshot.latestDates.matches,
        snapshot.latestDates.standings,
        snapshot.latestDates.news,
        snapshot.latestDates.settings,
      ]
        .filter((d): d is string => Boolean(d))
        .sort()
        .pop() || todayIso,
    standings: snapshot.latestDates.standings || snapshot.latestDates.matches || todayIso,
    fixtures: snapshot.latestDates.matches || todayIso,
    news: snapshot.latestDates.news || todayIso,
    membership: snapshot.latestDates.settings || todayIso,
    shop: snapshot.latestDates.products || snapshot.latestDates.settings || todayIso,
    about: snapshot.latestDates.settings || todayIso,
    contact: snapshot.latestDates.settings || todayIso,
  };

  const urlBlocks = PUBLIC_SEO_ROUTES.map((item) => {
    const loc = `${CANONICAL_ORIGIN}${item.path}`;
    const lastmod = routeLastMod[item.route] || todayIso;
    const imageBlock =
      item.route === 'home'
        ? `\n    <image:image>\n      <image:loc>${DEFAULT_SITE_LOGO}</image:loc>\n      <image:title>HALABA City FC (ሀላባ ከተማ እግርኳስ ክለብ) Crest</image:loc>\n    </image:image>\n    <image:image>\n      <image:loc>${DEFAULT_HERO_IMAGE}</image:loc>\n      <image:title>Halaba Stadium — Home of HALABA City FC (Berberewochu)</image:loc>\n    </image:image>`
        : item.route === 'shop' && snapshot.products[0]?.imageUrl
          ? `\n    <image:image>\n      <image:loc>${escapeHtml(snapshot.products[0].imageUrl)}</image:loc>\n      <image:title>${escapeHtml(snapshot.products[0].nameEn)}</image:title>\n    </image:image>`
          : item.route === 'news' && snapshot.news[0]?.imageUrl
            ? `\n    <image:image>\n      <image:loc>${escapeHtml(snapshot.news[0].imageUrl)}</image:loc>\n      <image:title>${escapeHtml(snapshot.news[0].titleEn)}</image:title>\n    </image:image>`
            : '';

    return `  <url>\n    <loc>${escapeHtml(loc)}</loc>\n    <lastmod>${escapeHtml(lastmod)}</lastmod>\n    <changefreq>${item.changefreq}</changefreq>\n    <priority>${item.priority}</priority>${imageBlock}\n  </url>`;
  }).join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"\n        xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">\n${urlBlocks}\n</urlset>\n`;
}
