import type {
  ClubInfo,
  Language,
  Match,
  NewsArticle,
  ShopItem,
  StandingTeam,
} from '../types';
import { getSafeImageUrl } from './url';

export type SeoPageRoute =
  | 'home'
  | 'fixtures'
  | 'standings'
  | 'news'
  | 'membership'
  | 'shop'
  | 'about'
  | 'contact'
  | 'admin';

export const SITE_ORIGIN = 'https://halabacitysc.com';
export const DEFAULT_CLUB_LOGO = `${SITE_ORIGIN}/pwa-512x512.png`;
export const HERO_OG_IMAGE = `${SITE_ORIGIN}/images/halaba_stadium_hero.webp`;
export const DEFAULT_OG_IMAGE = HERO_OG_IMAGE;
export const OFFICIAL_FACEBOOK_URL = 'https://www.facebook.com/halabasportt/';

const VALID_ROUTE_SET = new Set<string>([
  'home',
  'fixtures',
  'standings',
  'news',
  'membership',
  'shop',
  'about',
  'contact',
  'admin',
]);

/**
 * Determines whether clean History API paths (/standings, /fixtures, etc.) should be used
 * instead of URL fragment (#hash) routing. Preserves #hash compatibility on Capacitor/WebView,
 * file://, or subpath mirrors like GitHub Pages (/halaba-fc/).
 */
export function shouldUseCleanPaths(): boolean {
  if (typeof window === 'undefined') return true;
  const { protocol, pathname } = window.location;
  if (!protocol.startsWith('http')) return false;
  if (Boolean((window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor?.isNativePlatform?.())) {
    return false;
  }
  const cleanSeg = pathname.replace(/^\/+|\/+$/g, '').toLowerCase();
  if (!cleanSeg) return true;
  return VALID_ROUTE_SET.has(cleanSeg);
}

export function getPagePath(page: SeoPageRoute): string {
  return page === 'home' ? '/' : `/${page}`;
}

export function getPageHref(page: SeoPageRoute): string {
  if (shouldUseCleanPaths()) {
    return getPagePath(page);
  }
  return page === 'home' ? '#home' : `#${page}`;
}

export function getCanonicalUrl(page: SeoPageRoute): string {
  if (page === 'home' || page === 'admin') {
    return `${SITE_ORIGIN}/`;
  }
  return `${SITE_ORIGIN}/${page}`;
}

function getAbsoluteAssetUrl(raw?: string | null): string {
  const safe = getSafeImageUrl(raw);
  if (!safe || safe.startsWith('data:')) return DEFAULT_OG_IMAGE;
  if (safe.startsWith('https://') || safe.startsWith('http://')) return safe;
  if (safe.startsWith('./')) return `${SITE_ORIGIN}/${safe.slice(2)}`;
  if (safe.startsWith('/')) return `${SITE_ORIGIN}${safe}`;
  return DEFAULT_OG_IMAGE;
}

function formatEatStartIso(dateStr?: string, timeStr?: string): string | undefined {
  if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return undefined;
  const cleanTime = timeStr && /^\d{2}:\d{2}$/.test(timeStr) ? `${timeStr}:00` : '15:00:00';
  return `${dateStr}T${cleanTime}+03:00`;
}

function mapMatchToSportsEventJsonLd(match: Match): Record<string, unknown> {
  const homeName = match.homeTeam?.name || 'Home Team';
  const awayName = match.awayTeam?.name || 'Away Team';
  const startDate = formatEatStartIso(match.date, match.kickoffTime);
  const eventStatus =
    match.status === 'POSTPONED'
      ? 'https://schema.org/EventPostponed'
      : 'https://schema.org/EventScheduled';

  return {
    '@type': 'SportsEvent',
    name: `${homeName} vs ${awayName} — ${match.competitionName || 'Ethiopian Premier League'}`,
    sport: 'Football',
    ...(startDate ? { startDate } : {}),
    eventStatus,
    eventAttendanceMode: 'https://schema.org/OfflineEventAttendanceMode',
    url: `${SITE_ORIGIN}/fixtures`,
    location: {
      '@type': 'Place',
      name: match.venue || 'Halaba Stadium',
      address: {
        '@type': 'PostalAddress',
        addressLocality: 'Halaba Kulito',
        addressCountry: 'ET',
      },
    },
    homeTeam: {
      '@type': 'SportsTeam',
      name: homeName,
    },
    awayTeam: {
      '@type': 'SportsTeam',
      name: awayName,
    },
    organizer: {
      '@type': 'SportsOrganization',
      name: 'Ethiopian Premier League',
    },
  };
}

export interface SeoParams {
  page: SeoPageRoute;
  language: Language;
  matches: Match[];
  standings: StandingTeam[];
  news: NewsArticle[];
  shopItems: ShopItem[];
  clubInfo: ClubInfo;
  selectedArticle?: NewsArticle | null;
  selectedMatch?: Match | null;
}

interface RouteMetaText {
  title: Record<Language, string>;
  description: Record<Language, string>;
  breadcrumbLabel: Record<Language, string>;
}

const ROUTE_META: Record<SeoPageRoute, RouteMetaText> = {
  home: {
    title: {
      en: 'Halaba City FC (Halaba Ketema) | Official Website — ሀላባ ከተማ እግርኳስ ክለብ',
      am: 'ሀላባ ከተማ እግርኳስ ክለብ (በርበሬዎቹ) | Halaba City FC Official Website',
      om: 'Halaba City FC (Halaba Ketema) | Marsariitii Idilee',
    },
    description: {
      en: 'Official site of HALABA City FC (ሀላባ ከተማ / በርበሬዎቹ). Live Ethiopian Premier League fixtures, standings (ደረጃ), news, kits & fan membership.',
      am: 'የሀላባ ከተማ እግርኳስ ክለብ (በርበሬዎቹ) ይፋዊ ድረ-ገጽ። የኢትዮጵያ ፕሪሚየር ሊግ ጨዋታዎች፣ ደረጃ፣ ዜናዎች፣ ማሊያ እና የደጋፊ አባልነት።',
      om: 'Marsariitii idilee HALABA City FC (Berberewochu). Tapha Priimeer Liigii Itoophiyaa, sadarkaa, oduu, maaliyaa fi miseensummaa.',
    },
    breadcrumbLabel: {
      en: 'Home',
      am: 'መነሻ',
      om: 'Fuula Jalqabaa',
    },
  },
  fixtures: {
    title: {
      en: 'Fixtures & Live Results | HALABA City FC (ሀላባ ከተማ)',
      am: 'ጨዋታዎች እና ቀጥታ ውጤቶች | ሀላባ ከተማ እግርኳስ ክለብ',
      om: 'Sagantaa Taphaa fi Bu’aa | HALABA City FC',
    },
    description: {
      en: 'Follow HALABA City FC (Halaba Ketema) upcoming Ethiopian Premier League fixtures, kickoff times (EAT), venues, and live match scores.',
      am: 'የሀላባ ከተማ (በርበሬዎቹ) ቀጣይ የኢትዮጵያ ፕሪሚየር ሊግ ጨዋታዎች፣ የጨዋታ ሰዓት፣ ስታዲየም እና የቀጥታ ውጤቶችን ይከታተሉ።',
      om: 'Sagantaa tapha Priimeer Liigii Itoophiyaa HALABA City FC, sa’aatii fi bu’aa kallattiin hordofaa.',
    },
    breadcrumbLabel: {
      en: 'Fixtures & Results',
      am: 'ጨዋታዎች',
      om: 'Taphoota',
    },
  },
  standings: {
    title: {
      en: 'Ethiopian Premier League Standings (ደረጃ) | HALABA City FC',
      am: 'የኢትዮጵያ ፕሪሚየር ሊግ ደረጃ ሰንጠረዥ | ሀላባ ከተማ ክለብ',
      om: 'Sadarkaa Priimeer Liigii Itoophiyaa | HALABA City FC',
    },
    description: {
      en: 'Live Ethiopian Premier League table showing HALABA City FC (ሀላባ ከተማ) points, wins, goal difference, and all 18 league clubs updated.',
      am: 'የሀላባ ከተማ እግርኳስ ክለብ የ2026/27 የኢትዮጵያ ፕሪሚየር ሊግ ደረጃ፣ ነጥብ፣ ግቦች እና የ18 ክለቦች ሙሉ ሰንጠረዥ።',
      om: 'Gabatee sadarkaa Priimeer Liigii Itoophiyaa bara 2026/27: qabxii, injifannoo fi goolii HALABA City FC.',
    },
    breadcrumbLabel: {
      en: 'Standings',
      am: 'ደረጃ ሰንጠረዥ',
      om: 'Sadarkaa',
    },
  },
  news: {
    title: {
      en: 'Club News & Match Reports (ዜናዎች) | HALABA City FC',
      am: 'የክለብ ዜናዎች እና የጨዋታ ዘገባዎች | ሀላባ ከተማ ክለብ',
      om: 'Oduu Kilabii fi Gabaasa Taphaa | HALABA City FC',
    },
    description: {
      en: 'Read official HALABA City FC (በርበሬዎቹ) announcements, match reports, transfer updates, and player interviews from Halaba Kulito.',
      am: 'የሀላባ ከተማ እግርኳስ ክለብ (በርበሬዎቹ) ይፋዊ መግለጫዎችን፣ የጨዋታ ዘገባዎችን፣ የዝውውር ዜናዎችን እና ቃለ-መጠይቆችን ያንብቡ።',
      om: 'Oduu haaraa, gabaasa taphaa, jijjiirraa taphattootaa fi gaaffii fi deebii HALABA City FC dubbisaa.',
    },
    breadcrumbLabel: {
      en: 'News',
      am: 'ዜናዎች',
      om: 'Oduu',
    },
  },
  membership: {
    title: {
      en: 'Official Supporter Membership (አባልነት) | HALABA City FC',
      am: 'የደጋፊዎች አባልነት ምዝገባ | ሀላባ ከተማ እግርኳስ ክለብ',
      om: 'Miseensummaa Deeggartootaa | HALABA City FC',
    },
    description: {
      en: 'Register for official HALABA City FC (በርበሬዎቹ) fan membership in minutes. Get your digital QR ID card and support the club.',
      am: 'የሀላባ ከተማ እግርኳስ ክለብ (በርበሬዎቹ) ይፋዊ ደጋፊ ይሁኑ። ዲጂታል QR መታወቂያዎን ያግኙና ክለብዎን ይደግፉ።',
      om: 'Miseensa idilee HALABA City FC ta’aa, waraqaa eenyummaa QR dijitaalaa argadhaa fi kilabii keessan deeggaraa.',
    },
    breadcrumbLabel: {
      en: 'Membership',
      am: 'አባልነት',
      om: 'Miseensummaa',
    },
  },
  shop: {
    title: {
      en: 'Official Club Shop & Kits (የክለብ ሱቅ) | HALABA City FC',
      am: 'ይፋዊ የሀላባ ከተማ ማሊያ እና ሱቅ | HALABA City FC',
      om: 'Suuqii fi Maaliyaa Idilee | HALABA City FC',
    },
    description: {
      en: 'Shop official HALABA City FC home and away jerseys, Berberewochu scarves, and fan gear with secure ETB checkout.',
      am: 'ይፋዊ የሀላባ ከተማ (በርበሬዎቹ) ዋና እና ተለዋጭ ማሊያዎችን እና የደጋፊ ቁሳቁሶችን በቻፓ በቀላሉ ይግዙ።',
      om: 'Maaliyaa idilee HALABA City FC fi meeshaalee deeggartootaa bittaa amansiisaa ETB tiin bitadhaa.',
    },
    breadcrumbLabel: {
      en: 'Club Shop',
      am: 'የክለብ ሱቅ',
      om: 'Suuqii',
    },
  },
  about: {
    title: {
      en: 'Squad, Staff & History Since 1966 | HALABA City FC',
      am: 'ተጫዋቾች፣ አሰልጣኞች እና የክለቡ ታሪክ (1966) | ሀላባ ከተማ',
      om: 'Taphattoota, Leenjistoota fi Seenaa | HALABA City FC',
    },
    description: {
      en: 'Explore the HALABA City FC first-team squad, technical staff, Halaba Stadium details, sponsors, and club history since 1966.',
      am: 'የሀላባ ከተማ እግርኳስ ክለብ ተጫዋቾችን፣ አሰልጣኞችን፣ የሀላባ ስታዲየም መረጃን እና ከ1966 ጀምሮ ያለውን ታሪክ ይወቁ።',
      om: 'Taphattoota garee jalqabaa, hojjettoota teeknikaa, Istaadiyeemii Halaabaa fi seenaa HALABA City FC bara 1966 irraa kaasee ilaalaa.',
    },
    breadcrumbLabel: {
      en: 'About & Squad',
      am: 'ስለ ክለቡ',
      om: 'Waa’ee Kilabii',
    },
  },
  contact: {
    title: {
      en: 'Contact Club Office & Press (ያግኙን) | HALABA City FC',
      am: 'የክለቡን ጽ/ቤት ያግኙ | ሀላባ ከተማ እግርኳስ ክለብ',
      om: 'Nu Quunnamaa | HALABA City FC',
    },
    description: {
      en: 'Contact HALABA City FC administration, media desk, and Halaba Stadium ticket office in Halaba Kulito, Central Ethiopia.',
      am: 'የሀላባ ከተማ እግርኳስ ክለብ ጽህፈት ቤትን፣ ሚዲያ ክፍልን እና በሀላባ ቁሊቶ የሚገኘውን የትኬት ቢሮ ያግኙ።',
      om: 'Waajjira bulchiinsa HALABA City FC, damee miidiyaa fi waajjira tikkeettii Istaadiyeemii Halaabaa quunnamaa.',
    },
    breadcrumbLabel: {
      en: 'Contact',
      am: 'ያግኙን',
      om: 'Nu Quunnamaa',
    },
  },
  admin: {
    title: {
      en: 'Club Admin Portal | HALABA City FC',
      am: 'የክለብ አስተዳደር | ሀላባ ከተማ እግርኳስ ክለብ',
      om: 'Bulchiinsa Kilabii | HALABA City FC',
    },
    description: {
      en: 'Authorized administration portal for HALABA City FC officials.',
      am: 'ለሀላባ ከተማ እግርኳስ ክለብ አስተዳዳሪዎች የተዘጋጀ ፖርታል።',
      om: 'Poortaalii bulchitoota HALABA City FC.',
    },
    breadcrumbLabel: {
      en: 'Admin',
      am: 'አስተዳደር',
      om: 'Bulchiinsa',
    },
  },
};

function ensureMetaTag(selector: string, attrName: 'name' | 'property', attrValue: string): HTMLMetaElement {
  let el = document.querySelector<HTMLMetaElement>(selector);
  if (!el) {
    el = document.createElement('meta');
    el.setAttribute(attrName, attrValue);
    document.head.appendChild(el);
  }
  return el;
}

export function buildDynamicJsonLdGraph(params: SeoParams): Record<string, unknown> {
  const { page, language, matches, standings, news, shopItems, clubInfo, selectedArticle, selectedMatch } = params;
  const canonicalUrl = getCanonicalUrl(page);
  const meta = ROUTE_META[page] || ROUTE_META.home;

  const sameAs = Array.from(
    new Set([
      OFFICIAL_FACEBOOK_URL,
      ...[
        clubInfo.socials?.facebook,
        clubInfo.socials?.telegram,
        clubInfo.socials?.youtube,
        clubInfo.socials?.twitter,
      ].filter((u): u is string => typeof u === 'string' && /^https?:\/\//i.test(u)),
    ])
  );

  const halabaStanding = standings.find(
    (s) => s.isHalaba || s.teamId === 'halaba' || s.teamName.toLowerCase().includes('halaba')
  );

  const sportsTeamNode: Record<string, unknown> = {
    '@type': 'SportsTeam',
    '@id': `${SITE_ORIGIN}/#team`,
    name: 'Halaba City FC',
    alternateName: [
      'Halaba Ketema',
      'Halaba City SC',
      'Alaba Ketema',
      'ሀላባ ከተማ እግርኳስ ክለብ',
      'በርበሬዎቹ',
    ],
    url: `${SITE_ORIGIN}/`,
    logo: DEFAULT_CLUB_LOGO,
    image: HERO_OG_IMAGE,
    sport: 'Football',
    foundingDate: String(clubInfo.founded || 1966),
    memberOf: {
      '@type': 'SportsOrganization',
      name: 'Ethiopian Premier League',
    },
    location: {
      '@type': 'StadiumOrArena',
      name: clubInfo.stadium?.name || 'Halaba Stadium',
      address: {
        '@type': 'PostalAddress',
        addressLocality: clubInfo.stadium?.city || 'Halaba Kulito',
        addressRegion: 'Central Ethiopia Region',
        addressCountry: 'ET',
      },
    },
    telephone: clubInfo.contact?.phone || '0465560886 / 0979949740',
    email: clubInfo.contact?.email || 'info@halabacitysc.com',
    sameAs,
  };

  const websiteNode: Record<string, unknown> = {
    '@type': 'WebSite',
    '@id': `${SITE_ORIGIN}/#website`,
    name: 'Halaba City FC Official Website',
    alternateName: 'Halaba Ketema',
    inLanguage: ['en', 'am', 'om'],
    url: `${SITE_ORIGIN}/`,
    publisher: { '@id': `${SITE_ORIGIN}/#team` },
  };

  const breadcrumbItems: Array<Record<string, unknown>> = [
    {
      '@type': 'ListItem',
      position: 1,
      name: ROUTE_META.home.breadcrumbLabel[language] || 'Home',
      item: `${SITE_ORIGIN}/`,
    },
  ];
  if (page !== 'home' && page !== 'admin') {
    breadcrumbItems.push({
      '@type': 'ListItem',
      position: 2,
      name: meta.breadcrumbLabel[language] || meta.breadcrumbLabel.en,
      item: canonicalUrl,
    });
  }

  const graph: Array<Record<string, unknown>> = [
    sportsTeamNode,
    websiteNode,
    {
      '@type': 'BreadcrumbList',
      itemListElement: breadcrumbItems,
    },
  ];

  // Live/upcoming match SportsEvent structured data
  const halabaMatches = matches.filter(
    (m) =>
      m.homeTeam?.isHalaba ||
      m.awayTeam?.isHalaba ||
      m.homeTeam?.id === 'halaba' ||
      m.awayTeam?.id === 'halaba'
  );
  const liveMatch = halabaMatches.find((m) => m.status === 'LIVE');
  const upcomingMatches = halabaMatches
    .filter((m) => m.status === 'UPCOMING')
    .sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());

  if (selectedMatch) {
    graph.push(mapMatchToSportsEventJsonLd(selectedMatch));
  } else if (page === 'home' || page === 'fixtures') {
    const featuredMatches = [
      ...(liveMatch ? [liveMatch] : []),
      ...upcomingMatches.slice(0, page === 'fixtures' ? 5 : 2),
    ];
    for (const m of featuredMatches) {
      graph.push(mapMatchToSportsEventJsonLd(m));
    }
  }

  if (selectedArticle) {
    graph.push({
      '@type': 'NewsArticle',
      headline: selectedArticle.title[language] || selectedArticle.title.en,
      description: selectedArticle.summary[language] || selectedArticle.summary.en,
      datePublished: selectedArticle.date,
      dateModified: selectedArticle.date,
      image: [getAbsoluteAssetUrl(selectedArticle.imageUrl)],
      inLanguage: language,
      author: {
        '@type': 'Organization',
        name: selectedArticle.author || 'HALABA City FC',
      },
      publisher: { '@id': `${SITE_ORIGIN}/#team` },
      mainEntityOfPage: {
        '@type': 'WebPage',
        '@id': `${SITE_ORIGIN}/news`,
      },
    });
  } else if (page === 'news' && news.length > 0) {
    graph.push({
      '@type': 'ItemList',
      name: 'Latest HALABA City FC News',
      itemListElement: news.slice(0, 6).map((article, index) => ({
        '@type': 'ListItem',
        position: index + 1,
        item: {
          '@type': 'NewsArticle',
          headline: article.title[language] || article.title.en,
          description: article.summary[language] || article.summary.en,
          datePublished: article.date,
          image: getAbsoluteAssetUrl(article.imageUrl),
          author: {
            '@type': 'Organization',
            name: article.author || 'HALABA City FC',
          },
          publisher: { '@id': `${SITE_ORIGIN}/#team` },
        },
      })),
    });
  }

  if (page === 'shop' && shopItems.length > 0) {
    graph.push({
      '@type': 'ItemList',
      name: 'HALABA City FC Official Merchandise',
      itemListElement: shopItems.slice(0, 8).map((item, idx) => {
        const name = typeof item.name === 'object' ? item.name[language] || item.name.en : item.name;
        const description =
          typeof item.description === 'object' ? item.description[language] || item.description.en : item.description;
        return {
          '@type': 'ListItem',
          position: idx + 1,
          item: {
            '@type': 'Product',
            name,
            description,
            image: getAbsoluteAssetUrl(item.imageUrl),
            brand: { '@type': 'Brand', name: 'HALABA City FC' },
            offers: {
              '@type': 'Offer',
              priceCurrency: 'ETB',
              price: String(item.price),
              availability:
                item.inStock === false
                  ? 'https://schema.org/OutOfStock'
                  : 'https://schema.org/InStock',
              url: `${SITE_ORIGIN}/shop`,
            },
          },
        };
      }),
    });
  }

  if (page === 'standings' && halabaStanding) {
    graph.push({
      '@type': 'WebPage',
      '@id': `${SITE_ORIGIN}/standings#webpage`,
      name: meta.title[language] || meta.title.en,
      url: `${SITE_ORIGIN}/standings`,
      description: `HALABA City FC currently sits #${halabaStanding.position} in the Ethiopian Premier League with ${halabaStanding.points} points from ${halabaStanding.played} matches.`,
      about: { '@id': `${SITE_ORIGIN}/#team` },
    });
  }

  if (page === 'membership') {
    graph.push({
      '@type': 'FAQPage',
      mainEntity: [
        {
          '@type': 'Question',
          name: 'How do I become an official HALABA City FC (Berberewochu) supporter member?',
          acceptedAnswer: {
            '@type': 'Answer',
            text: 'Complete the official membership registration form on halabacitysc.com/membership, choose your supporter tier, and complete your Chapa payment to receive an instant digital QR membership ID card.',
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

  if (page === 'contact') {
    graph.push({
      '@type': 'ContactPage',
      '@id': `${SITE_ORIGIN}/contact#webpage`,
      url: `${SITE_ORIGIN}/contact`,
      name: meta.title[language] || meta.title.en,
      mainEntity: {
        '@type': 'SportsOrganization',
        name: 'HALABA City FC',
        telephone: clubInfo.contact?.phone,
        email: clubInfo.contact?.email,
        address: {
          '@type': 'PostalAddress',
          streetAddress: clubInfo.contact?.address,
          addressLocality: 'Halaba Kulito',
          addressCountry: 'ET',
        },
      },
    });
  }

  return {
    '@context': 'https://schema.org',
    '@graph': graph,
  };
}

export function applyPageSeoMetadata(params: SeoParams): void {
  if (typeof document === 'undefined') return;

  const { page, language, standings, selectedArticle, selectedMatch } = params;
  const routeMeta = ROUTE_META[page] || ROUTE_META.home;

  document.documentElement.lang = language;

  let title = routeMeta.title[language] || routeMeta.title.en;
  let description = routeMeta.description[language] || routeMeta.description.en;
  let ogType = 'website';
  let ogImage = DEFAULT_OG_IMAGE;

  const halabaStanding = standings.find(
    (s) => s.isHalaba || s.teamId === 'halaba' || s.teamName.toLowerCase().includes('halaba')
  );

  if (page === 'standings' && halabaStanding && language === 'en') {
    description = `Ethiopian Premier League 2026/27 table: HALABA City FC sits #${halabaStanding.position} with ${halabaStanding.points} pts (${halabaStanding.played} played, ${halabaStanding.won}W-${halabaStanding.drawn}D-${halabaStanding.lost}L).`;
  }

  if (selectedArticle) {
    const articleTitle = selectedArticle.title[language] || selectedArticle.title.en;
    const articleSummary = selectedArticle.summary[language] || selectedArticle.summary.en;
    if (articleTitle) {
      title = `${articleTitle.slice(0, 48)} | HALABA City FC`;
    }
    if (articleSummary) {
      description = articleSummary.slice(0, 158);
    }
    ogType = 'article';
    ogImage = getAbsoluteAssetUrl(selectedArticle.imageUrl);
  } else if (selectedMatch) {
    const home = selectedMatch.homeTeam?.name || 'Home';
    const away = selectedMatch.awayTeam?.name || 'Away';
    title = `${home} vs ${away} (${selectedMatch.date}) | HALABA City FC`;
    description = `${home} vs ${away} in the ${selectedMatch.competitionName || 'Ethiopian Premier League'} on ${selectedMatch.date} at ${selectedMatch.kickoffTime} EAT (${selectedMatch.venue}).`;
  }

  const canonicalUrl = getCanonicalUrl(page);
  const robotsContent =
    page === 'admin'
      ? 'noindex, nofollow'
      : 'index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1';

  document.title = title;

  ensureMetaTag('meta[name="description"]', 'name', 'description').content = description;
  ensureMetaTag('meta[name="robots"]', 'name', 'robots').content = robotsContent;
  ensureMetaTag('meta[property="og:type"]', 'property', 'og:type').content = ogType;
  ensureMetaTag('meta[property="og:title"]', 'property', 'og:title').content = title;
  ensureMetaTag('meta[property="og:description"]', 'property', 'og:description').content = description;
  ensureMetaTag('meta[property="og:url"]', 'property', 'og:url').content = canonicalUrl;
  ensureMetaTag('meta[property="og:image"]', 'property', 'og:image').content = ogImage;
  ensureMetaTag('meta[name="twitter:title"]', 'name', 'twitter:title').content = title;
  ensureMetaTag('meta[name="twitter:description"]', 'name', 'twitter:description').content = description;
  ensureMetaTag('meta[name="twitter:image"]', 'name', 'twitter:image').content = ogImage;

  let canonicalEl = document.querySelector<HTMLLinkElement>('link[rel="canonical"]');
  if (!canonicalEl) {
    canonicalEl = document.createElement('link');
    canonicalEl.rel = 'canonical';
    document.head.appendChild(canonicalEl);
  }
  canonicalEl.href = canonicalUrl;

  const jsonLdId = 'halaba-dynamic-jsonld';
  let jsonLdScript = document.getElementById(jsonLdId) as HTMLScriptElement | null;
  if (page === 'admin') {
    if (jsonLdScript) jsonLdScript.remove();
    return;
  }

  if (!jsonLdScript) {
    jsonLdScript = document.createElement('script');
    jsonLdScript.id = jsonLdId;
    jsonLdScript.type = 'application/ld+json';
    document.head.appendChild(jsonLdScript);
  }
  jsonLdScript.textContent = JSON.stringify(buildDynamicJsonLdGraph(params));
}
