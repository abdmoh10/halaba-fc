/**
 * Cloudflare Pages Function: /api/fixtures/live
 * Fetches official Halaba City FC fixtures and results from the upstream league feed
 * (Ethiopian Premier League, Season 2026-2027).
 * Strictly filters and delivers ONLY fixtures and results involving Halaba City FC.
 */

import { PagesContext } from '../../../cf-lib/d1';
import { withPublicEdgeCache } from '../../../cf-lib/cache';
import { enforceApiRateLimit } from '../../../cf-lib/rateLimit';
import {
  parseSportsDbMatchStatus,
  resolveAuthoritativeEplVenue,
  toProxiedBadgeUrl,
} from '../../../cf-lib/sportsdb';

const LIVE_FIXTURES_CACHE_CONTROL = 'public, max-age=45, s-maxage=90, stale-while-revalidate=180';

interface TeamInfo {
  id: string;
  name: string;
  isHalaba: boolean;
  logo?: string;
}

interface MatchFixture {
  id: string;
  competition: string;
  competitionName: string;
  date: string;
  kickoffTime: string;
  venue: string;
  homeTeam: TeamInfo;
  awayTeam: TeamInfo;
  status: 'UPCOMING' | 'LIVE' | 'FINISHED';
  score?: { home: number; away: number };
  halftimeScore?: { home: number; away: number };
  liveMinute?: number;
  livePeriod?: string;
  scorers?: { player: string; minute: number; team: 'home' | 'away' }[];
  round?: string;
  summary?: string;
}

// In-isolate cache (3-minute default TTL, 30-second TTL while a match is LIVE)
let cachedHalabaFixtures: MatchFixture[] | null = null;
let lastFixturesSyncTime = 0;

async function produceLiveFixturesResponse(bypassCache: boolean): Promise<Response> {
  const jsonHeaders = {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': LIVE_FIXTURES_CACHE_CONTROL,
    'X-Content-Type-Options': 'nosniff',
  };

  try {
    const now = Date.now();
    const hasLiveCached = Boolean(cachedHalabaFixtures?.some((m) => m.status === 'LIVE'));
    const cacheTtlMs = hasLiveCached ? 30000 : 180000;
    if (!bypassCache && cachedHalabaFixtures && cachedHalabaFixtures.length > 0 && now - lastFixturesSyncTime < cacheTtlMs) {
      return new Response(
        JSON.stringify({
          success: true,
          source: 'Official League Feed (Cached)',
          season: '2026-2027',
          count: cachedHalabaFixtures.length,
          fixtures: cachedHalabaFixtures,
        }),
        { status: 200, headers: jsonHeaders }
      );
    }

    const HALABA_UPSTREAM_ID = '157333';

    const parseSafeJson = async (res: Response): Promise<any | null> => {
      if (!res.ok) return null;
      const text = await res.text();
      if (!text || text.trim().startsWith('<')) return null;
      try {
        return JSON.parse(text);
      } catch {
        return null;
      }
    };

    const utcTimeToEat = (strTime?: string, fallback = '15:00'): string => {
      if (!strTime || typeof strTime !== 'string') return fallback;
      const match = strTime.trim().match(/^(\d{2}):(\d{2})/);
      if (!match) return fallback;
      const utcH = Number.parseInt(match[1], 10);
      const m = match[2];
      if (!Number.isFinite(utcH)) return fallback;
      const eatH = (utcH + 3) % 24;
      return `${String(eatH).padStart(2, '0')}:${m}`;
    };

    const normalizeTeam = (name: string, id?: string): TeamInfo => {
      const s = (name || '').toLowerCase();
      const idStr = String(id || '');
      if (s.includes('halaba')) return { id: 'halaba', name: 'Halaba Ketema (በርበሬዎቹ)', isHalaba: true };
      if (s.includes('cbe') || s.includes('nigd')) return { id: 'cbe_sa', name: 'Ethiopia Nigd Bank (CBE SA)', isHalaba: false };
      if (s.includes('medhin') || s.includes('insurance')) return { id: 'insurance', name: 'Ethiopian Medhin (Insurance)', isHalaba: false };
      if (s.includes('adama')) return { id: 'adama', name: 'Adama Kenema SC', isHalaba: false };
      if (s.includes('electric')) return { id: 'electric', name: 'Ethio Electric', isHalaba: false };
      if (s.includes('bahir')) return { id: 'bahirdar', name: 'Bahir Dar Kenema', isHalaba: false };
      if (s.includes('fasil')) return { id: 'fasil', name: 'Fasil Kenema', isHalaba: false };
      if (s.includes('bunna') && !s.includes('sidama')) return { id: 'bunna', name: 'Ethiopian Coffee SC', isHalaba: false };
      if (s.includes('coffee') && !s.includes('sidama')) return { id: 'bunna', name: 'Ethiopian Coffee SC', isHalaba: false };
      if (s.includes('george') || s.includes('giorgis')) return { id: 'saintgeorge', name: 'Saint George SC', isHalaba: false };
      if (s.includes('defence') || s.includes('mekelakeya') || s.includes('mechal')) return { id: 'defence', name: 'Mechal (Defence Force)', isHalaba: false };
      if (s.includes('welwalo')) return { id: 'welwalo', name: 'Welwalo Adigrat University', isHalaba: false };
      if (s.includes('dicha') || s.includes('wolaitta')) return { id: 'wolaitta', name: 'Wolaitta Dicha', isHalaba: false };
      if (s.includes('hosaena') || s.includes('hossana') || s.includes('hadiya')) return { id: 'hosaena', name: 'Hadiya Hosaena', isHalaba: false };
      if (s.includes('chencha') || s.includes('gamo')) return { id: 'gamochencha', name: 'Gamo Chencha', isHalaba: false };
      if (s.includes('sidama')) return { id: 'sidama', name: 'Sidama Coffee SC', isHalaba: false };
      if (s.includes('hawassa')) return { id: 'hawassa', name: 'Hawassa Kenema SC', isHalaba: false };
      if (s.includes('shaggar') || s.includes('sheger')) return { id: 'shaggar', name: 'Shaggar City FC', isHalaba: false };
      if (s.includes('negelle') || s.includes('negele')) return { id: 'negelle', name: 'Negelle Arsi FC', isHalaba: false };

      switch (idStr) {
        case '157333':
          return { id: 'halaba', name: 'Halaba Ketema (በርበሬዎቹ)', isHalaba: true };
        case '149377':
          return { id: 'cbe_sa', name: 'Ethiopia Nigd Bank (CBE SA)', isHalaba: false };
        case '146921':
          return { id: 'insurance', name: 'Ethiopian Medhin (Insurance)', isHalaba: false };
        case '141024':
          return { id: 'adama', name: 'Adama Kenema SC', isHalaba: false };
        case '146920':
          return { id: 'electric', name: 'Ethio Electric', isHalaba: false };
        case '141026':
          return { id: 'bahirdar', name: 'Bahir Dar Kenema', isHalaba: false };
        case '141029':
          return { id: 'fasil', name: 'Fasil Kenema', isHalaba: false };
        case '141028':
          return { id: 'bunna', name: 'Ethiopian Coffee SC', isHalaba: false };
        case '141030':
          return { id: 'saintgeorge', name: 'Saint George SC', isHalaba: false };
        case '143767':
          return { id: 'defence', name: 'Mechal (Defence Force)', isHalaba: false };
        case '149378':
          return { id: 'welwalo', name: 'Welwalo Adigrat University', isHalaba: false };
        case '141032':
          return { id: 'wolaitta', name: 'Wolaitta Dicha', isHalaba: false };
        case '141033':
          return { id: 'hosaena', name: 'Hadiya Hosaena', isHalaba: false };
        case '157334':
          return { id: 'gamochencha', name: 'Gamo Chencha', isHalaba: false };
        case '141031':
          return { id: 'sidama', name: 'Sidama Coffee SC', isHalaba: false };
        case '141025':
          return { id: 'hawassa', name: 'Hawassa Kenema SC', isHalaba: false };
        case '153586':
          return { id: 'shaggar', name: 'Shaggar City FC', isHalaba: false };
        case '153585':
          return { id: 'negelle', name: 'Negelle Arsi FC', isHalaba: false };
        default:
          return { id: idStr || s.replace(/[^a-z0-9]/g, ''), name: name || 'Team', isHalaba: false };
      }
    };

    // Baseline verified 2026/27 Halaba City FC EPL campaign matches
    const baselineHalabaMatches: MatchFixture[] = [
      {
        id: 'm-epl-rd1',
        competition: 'ETHIOPIAN_PREMIER_LEAGUE',
        competitionName: 'Ethiopian Premier League',
        date: '2026-10-09',
        kickoffTime: '15:00',
        venue: 'Halaba Stadium, Halaba Kulito',
        homeTeam: { id: 'halaba', name: 'Halaba Ketema', isHalaba: true },
        awayTeam: { id: 'welwalo', name: 'Welwalo Adigrat University', isHalaba: false },
        status: 'FINISHED',
        score: { home: 1, away: 1 },
        halftimeScore: { home: 1, away: 0 },
        round: 'Round 1',
        summary: 'Round 1 opener: Halaba Ketema earned their first Ethiopian Premier League point in a hard-fought 1-1 draw with Welwalo Adigrat University at Halaba Stadium.',
      },
      {
        id: 'm-epl-rd2',
        competition: 'ETHIOPIAN_PREMIER_LEAGUE',
        competitionName: 'Ethiopian Premier League',
        date: '2026-10-16',
        kickoffTime: '15:00',
        venue: 'Halaba Stadium, Halaba Kulito',
        homeTeam: { id: 'halaba', name: 'Halaba Ketema', isHalaba: true },
        awayTeam: { id: 'bahirdar', name: 'Bahir Dar Kenema', isHalaba: false },
        status: 'FINISHED',
        score: { home: 1, away: 0 },
        halftimeScore: { home: 0, away: 0 },
        round: 'Round 2',
        summary: 'Historic Round 2 triumph: Halaba Ketema defeated Bahir Dar Kenema 1-0 at Halaba Stadium to capture their first ever victory in the Ethiopian Premier League.',
      },
      {
        id: 'm-epl-rd3',
        competition: 'ETHIOPIAN_PREMIER_LEAGUE',
        competitionName: 'Ethiopian Premier League',
        date: '2026-10-20',
        kickoffTime: '15:00',
        venue: 'Halaba Stadium, Halaba Kulito',
        homeTeam: { id: 'halaba', name: 'Halaba Ketema', isHalaba: true },
        awayTeam: { id: 'fasil', name: 'Fasil Kenema', isHalaba: false },
        status: 'FINISHED',
        score: { home: 1, away: 1 },
        halftimeScore: { home: 1, away: 0 },
        round: 'Round 3',
        summary: 'Round 3: Halaba Ketema maintained their undefeated home record at Halaba Stadium in an electric 1-1 thriller against Fasil Kenema.',
      },
      {
        id: 'm-epl-rd4',
        competition: 'ETHIOPIAN_PREMIER_LEAGUE',
        competitionName: 'Ethiopian Premier League',
        date: '2026-10-26',
        kickoffTime: '15:00',
        venue: 'Adama Science and Technology University Stadium',
        homeTeam: { id: 'wolaitta', name: 'Wolaitta Dicha', isHalaba: false },
        awayTeam: { id: 'halaba', name: 'Halaba Ketema', isHalaba: true },
        status: 'FINISHED',
        score: { home: 6, away: 0 },
        round: 'Round 4',
        summary: 'Round 4 away trip against Wolaitta Dicha.',
      },
      {
        id: 'm-epl-rd5',
        competition: 'ETHIOPIAN_PREMIER_LEAGUE',
        competitionName: 'Ethiopian Premier League',
        date: '2026-10-30',
        kickoffTime: '15:00',
        venue: 'Halaba Stadium, Halaba Kulito',
        homeTeam: { id: 'halaba', name: 'Halaba Ketema', isHalaba: true },
        awayTeam: { id: 'hosaena', name: 'Hadiya Hosaena', isHalaba: false },
        status: 'FINISHED',
        score: { home: 2, away: 1 },
        round: 'Round 5',
        summary: 'Round 5 victory: The Berberewochu secured a 2-1 win over Hadiya Hosaena at Halaba Stadium.',
      },
      {
        id: 'm-epl-rd6',
        competition: 'ETHIOPIAN_PREMIER_LEAGUE',
        competitionName: 'Ethiopian Premier League',
        date: '2026-11-22',
        kickoffTime: '15:30',
        venue: 'Addis Ababa Stadium',
        homeTeam: { id: 'electric', name: 'Ethio Electric', isHalaba: false },
        awayTeam: { id: 'halaba', name: 'Halaba Ketema', isHalaba: true },
        status: 'FINISHED',
        score: { home: 1, away: 0 },
        round: 'Round 6',
        summary: 'Ethio Electric 1 - 0 Halaba Ketema (November 22, 2026). Tightly contested Round 6 clash at Addis Ababa Stadium.',
      },
      {
        id: 'm-epl-rd7',
        competition: 'ETHIOPIAN_PREMIER_LEAGUE',
        competitionName: 'Ethiopian Premier League',
        date: '2026-11-27',
        kickoffTime: '15:30',
        venue: 'Addis Ababa Stadium',
        homeTeam: { id: 'bunna', name: 'Ethiopian Coffee SC', isHalaba: false },
        awayTeam: { id: 'halaba', name: 'Halaba Ketema', isHalaba: true },
        status: 'FINISHED',
        score: { home: 1, away: 1 },
        scorers: [
          { player: 'Taiba Mbonyumwami', minute: 49, team: 'home' },
          { player: 'Shimekt Gugsa', minute: 55, team: 'away' },
        ],
        round: 'Round 7',
        summary: 'Ethiopian Coffee SC 1 - 1 Halaba Ketema (November 27, 2026). Shimekt Gugsa converted a 55th-minute penalty to earn a valuable point at Addis Ababa Stadium.',
      },
      {
        id: 'm-epl-rd8',
        competition: 'ETHIOPIAN_PREMIER_LEAGUE',
        competitionName: 'Ethiopian Premier League',
        date: '2026-12-06',
        kickoffTime: '15:30',
        venue: 'Addis Ababa Stadium',
        homeTeam: { id: 'saintgeorge', name: 'Saint George SC', isHalaba: false },
        awayTeam: { id: 'halaba', name: 'Halaba Ketema', isHalaba: true },
        status: 'UPCOMING',
        round: 'Round 8',
      },
      {
        id: 'm-epl-rd9',
        competition: 'ETHIOPIAN_PREMIER_LEAGUE',
        competitionName: 'Ethiopian Premier League',
        date: '2026-12-12',
        kickoffTime: '15:00',
        venue: 'Halaba Stadium, Halaba Kulito',
        homeTeam: { id: 'halaba', name: 'Halaba Ketema', isHalaba: true },
        awayTeam: { id: 'cbe_sa', name: 'Ethiopia Nigd Bank (CBE SA)', isHalaba: false },
        status: 'UPCOMING',
        round: 'Round 9',
      },
      {
        id: 'm-epl-rd10',
        competition: 'ETHIOPIAN_PREMIER_LEAGUE',
        competitionName: 'Ethiopian Premier League',
        date: '2026-12-19',
        kickoffTime: '15:00',
        venue: 'Addis Ababa Stadium',
        homeTeam: { id: 'insurance', name: 'Ethiopian Medhin (Insurance)', isHalaba: false },
        awayTeam: { id: 'halaba', name: 'Halaba Ketema', isHalaba: true },
        status: 'UPCOMING',
        round: 'Round 10',
      },
      {
        id: 'm-epl-rd11',
        competition: 'ETHIOPIAN_PREMIER_LEAGUE',
        competitionName: 'Ethiopian Premier League',
        date: '2026-12-26',
        kickoffTime: '15:00',
        venue: 'Halaba Stadium, Halaba Kulito',
        homeTeam: { id: 'halaba', name: 'Halaba Ketema', isHalaba: true },
        awayTeam: { id: 'adama', name: 'Adama Kenema SC', isHalaba: false },
        status: 'UPCOMING',
        round: 'Round 11',
      },
      {
        id: 'm-epl-rd12',
        competition: 'ETHIOPIAN_PREMIER_LEAGUE',
        competitionName: 'Ethiopian Premier League',
        date: '2027-01-02',
        kickoffTime: '15:00',
        venue: 'Hawassa University Stadium',
        homeTeam: { id: 'sidama', name: 'Sidama Coffee SC', isHalaba: false },
        awayTeam: { id: 'halaba', name: 'Halaba Ketema', isHalaba: true },
        status: 'UPCOMING',
        round: 'Round 12',
      },
      {
        id: 'm-epl-rd13',
        competition: 'ETHIOPIAN_PREMIER_LEAGUE',
        competitionName: 'Ethiopian Premier League',
        date: '2027-01-09',
        kickoffTime: '15:00',
        venue: 'Halaba Stadium, Halaba Kulito',
        homeTeam: { id: 'halaba', name: 'Halaba Ketema', isHalaba: true },
        awayTeam: { id: 'hawassa', name: 'Hawassa Kenema SC', isHalaba: false },
        status: 'UPCOMING',
        round: 'Round 13',
      },
      {
        id: 'm-epl-rd14',
        competition: 'ETHIOPIAN_PREMIER_LEAGUE',
        competitionName: 'Ethiopian Premier League',
        date: '2027-01-16',
        kickoffTime: '15:00',
        venue: 'Addis Ababa Stadium',
        homeTeam: { id: 'defence', name: 'Mechal (Defence Force)', isHalaba: false },
        awayTeam: { id: 'halaba', name: 'Halaba Ketema', isHalaba: true },
        status: 'UPCOMING',
        round: 'Round 14',
      },
      {
        id: 'm-epl-rd15',
        competition: 'ETHIOPIAN_PREMIER_LEAGUE',
        competitionName: 'Ethiopian Premier League',
        date: '2027-01-23',
        kickoffTime: '15:00',
        venue: 'Halaba Stadium, Halaba Kulito',
        homeTeam: { id: 'halaba', name: 'Halaba Ketema', isHalaba: true },
        awayTeam: { id: 'shaggar', name: 'Shaggar City FC', isHalaba: false },
        status: 'UPCOMING',
        round: 'Round 15',
      },
      {
        id: 'm-epl-rd16',
        competition: 'ETHIOPIAN_PREMIER_LEAGUE',
        competitionName: 'Ethiopian Premier League',
        date: '2027-01-30',
        kickoffTime: '15:00',
        venue: 'Hawassa University Stadium',
        homeTeam: { id: 'negelle', name: 'Negelle Arsi FC', isHalaba: false },
        awayTeam: { id: 'halaba', name: 'Halaba Ketema', isHalaba: true },
        status: 'UPCOMING',
        round: 'Round 16',
      },
      {
        id: 'm-epl-rd17',
        competition: 'ETHIOPIAN_PREMIER_LEAGUE',
        competitionName: 'Ethiopian Premier League',
        date: '2027-02-06',
        kickoffTime: '15:00',
        venue: 'Halaba Stadium, Halaba Kulito',
        homeTeam: { id: 'halaba', name: 'Halaba Ketema', isHalaba: true },
        awayTeam: { id: 'gamochencha', name: 'Gamo Chencha', isHalaba: false },
        status: 'UPCOMING',
        round: 'Round 17',
      },
    ];

    const fixturesMap = new Map<string, MatchFixture>();
    baselineHalabaMatches.forEach((m) => fixturesMap.set(m.id, { ...m }));

    // Fetch live data safely from upstream feed on the server without triggering rate limits
    let liveFixturesFetched = false;
    try {
      const [nextRes, lastRes] = await Promise.allSettled([
        fetch('https://www.thesportsdb.com/api/v1/json/123/eventsnext.php?id=' + HALABA_UPSTREAM_ID).then(parseSafeJson),
        fetch('https://www.thesportsdb.com/api/v1/json/123/eventslast.php?id=' + HALABA_UPSTREAM_ID).then(parseSafeJson),
      ]);

      const rawEvents: any[] = [];
      const hasNextEvents =
        nextRes.status === 'fulfilled' && Array.isArray(nextRes.value?.events) && nextRes.value.events.length > 0;
      if (hasNextEvents) {
        rawEvents.push(...nextRes.value.events);
      }
      if (lastRes.status === 'fulfilled' && Array.isArray(lastRes.value?.results)) {
        rawEvents.push(...lastRes.value.results);
      }

      if (!hasNextEvents) {
        const round8Res = await fetch(
          'https://www.thesportsdb.com/api/v1/json/123/eventsround.php?id=4959&r=8&s=2026-2027'
        ).then(parseSafeJson);
        if (Array.isArray(round8Res?.events)) {
          rawEvents.push(...round8Res.events);
        }
      }

      // Deduplicate by idEvent before merging
      const uniqueEventsMap = new Map<string, any>();
      for (const ev of rawEvents) {
        if (ev?.idEvent) {
          uniqueEventsMap.set(String(ev.idEvent), ev);
        }
      }

      // Filter strictly for Halaba City FC matches
      const halabaEvents = Array.from(uniqueEventsMap.values()).filter((e) => {
        const homeId = String(e.idHomeTeam || '');
        const awayId = String(e.idAwayTeam || '');
        const homeName = String(e.strHomeTeam || '').toLowerCase();
        const awayName = String(e.strAwayTeam || '').toLowerCase();
        const evName = String(e.strEvent || '').toLowerCase();
        return (
          homeId === HALABA_UPSTREAM_ID ||
          awayId === HALABA_UPSTREAM_ID ||
          homeName.includes('halaba') ||
          awayName.includes('halaba') ||
          evName.includes('halaba')
        );
      });

      if (halabaEvents.length > 0) {
        liveFixturesFetched = true;
      }

      // Merge live data into Halaba fixtures
      halabaEvents.forEach((e) => {
        const roundNum = e.intRound ? parseInt(e.intRound, 10) : null;
        const matchKey = roundNum ? `m-epl-rd${roundNum}` : `m-ev-${e.idEvent}`;
        const existing = fixturesMap.get(matchKey) || {
          id: matchKey,
          competition: 'ETHIOPIAN_PREMIER_LEAGUE',
          competitionName: 'Ethiopian Premier League',
          date: '',
          kickoffTime: '15:00',
          venue: 'Halaba Stadium, Halaba Kulito',
          homeTeam: { id: 'halaba', name: 'Halaba Ketema', isHalaba: true },
          awayTeam: { id: 'away', name: 'Away Team', isHalaba: false },
          status: 'UPCOMING' as const,
        };

        const homeTeam = normalizeTeam(e.strHomeTeam, e.idHomeTeam);
        const awayTeam = normalizeTeam(e.strAwayTeam, e.idAwayTeam);

        const parsedState = parseSportsDbMatchStatus(e, now);
        const authoritativeVenue = resolveAuthoritativeEplVenue(homeTeam.id, e.strVenue, existing.venue);

        fixturesMap.set(matchKey, {
          ...existing,
          id: matchKey,
          competition: 'ETHIOPIAN_PREMIER_LEAGUE',
          competitionName: e.strLeague || 'Ethiopian Premier League',
          date: e.dateEvent || existing.date,
          kickoffTime: utcTimeToEat(e.strTime, existing.kickoffTime || '15:00'),
          venue: authoritativeVenue,
          homeTeam: {
            ...homeTeam,
            logo: e.strHomeTeamBadge
              ? toProxiedBadgeUrl(String(e.strHomeTeamBadge))
              : toProxiedBadgeUrl(existing.homeTeam?.logo),
          },
          awayTeam: {
            ...awayTeam,
            logo: e.strAwayTeamBadge
              ? toProxiedBadgeUrl(String(e.strAwayTeamBadge))
              : toProxiedBadgeUrl(existing.awayTeam?.logo),
          },
          status: parsedState.status,
          score: parsedState.score,
          liveMinute: parsedState.liveMinute,
          livePeriod: parsedState.livePeriod,
          round: e.intRound ? `Round ${e.intRound}` : existing.round,
          summary:
            existing.summary ||
            `${homeTeam.name} vs ${awayTeam.name} in Ethiopian Premier League ${e.intRound ? `Round ${e.intRound}` : ''}`,
        });
      });
    } catch (err: any) {
      console.warn('[League Fixtures Fetch Notice]:', err?.message || err);
    }

    // Preserve previously cached live fixtures if upstream returned empty/rate-limited
    if (!liveFixturesFetched && cachedHalabaFixtures && cachedHalabaFixtures.length > 0) {
      return new Response(
        JSON.stringify({
          success: true,
          liveFetched: false,
          source: 'Official League Feed (Cached)',
          season: '2026-2027',
          league: 'Ethiopian Premier League',
          count: cachedHalabaFixtures.length,
          fixtures: cachedHalabaFixtures,
        }),
        { status: 200, headers: jsonHeaders }
      );
    }

    // Convert map to array and strictly filter for Halaba matches only
    const allHalabaFixtures = Array.from(fixturesMap.values()).filter(
      (m: MatchFixture) =>
        m.homeTeam?.isHalaba ||
        m.awayTeam?.isHalaba ||
        m.homeTeam?.id === 'halaba' ||
        m.awayTeam?.id === 'halaba' ||
        m.homeTeam?.name?.toLowerCase().includes('halaba') ||
        m.awayTeam?.name?.toLowerCase().includes('halaba')
    );

    // Sort by date chronologically
    allHalabaFixtures.sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());

    // Update in-memory cache only when live data succeeded or cache was empty
    if (liveFixturesFetched || !cachedHalabaFixtures || cachedHalabaFixtures.length === 0) {
      cachedHalabaFixtures = allHalabaFixtures;
      lastFixturesSyncTime = Date.now();
    }

    return new Response(
      JSON.stringify({
        success: true,
        liveFetched: liveFixturesFetched,
        source: liveFixturesFetched ? 'Official League Live Feed' : 'Official League Baseline',
        season: '2026-2027',
        league: 'Ethiopian Premier League',
        count: allHalabaFixtures.length,
        fixtures: allHalabaFixtures,
      }),
      { status: 200, headers: jsonHeaders }
    );
  } catch (err: any) {
    console.warn('[Error in /api/fixtures/live]:', err?.message || err);
    if (cachedHalabaFixtures && cachedHalabaFixtures.length > 0) {
      return new Response(
        JSON.stringify({
          success: true,
          source: 'Official League Feed (Cached)',
          season: '2026-2027',
          count: cachedHalabaFixtures.length,
          fixtures: cachedHalabaFixtures,
        }),
        { status: 200, headers: jsonHeaders }
      );
    }
    return new Response(
      JSON.stringify({
        success: false,
        error: 'Failed to sync Halaba fixtures from live feed',
      }),
      { status: 500, headers: { ...jsonHeaders, 'Cache-Control': 'no-store' } }
    );
  }
}

export async function onRequestGet(context?: PagesContext): Promise<Response> {
  if (context?.request) {
    const rateLimited = enforceApiRateLimit(context.request, 'fixtures-live', 120, 60_000, {
      'Access-Control-Allow-Origin': '*',
      'X-Content-Type-Options': 'nosniff',
    });
    if (rateLimited) return rateLimited;
  }

  const url = context?.request ? new URL(context.request.url) : null;
  const bypassCache = url?.searchParams.get('refresh') === '1';

  if (context?.request) {
    const canonicalUrl = `${url!.origin}/api/fixtures/live`;
    const { response } = await withPublicEdgeCache(
      {
        request: context.request,
        cacheControl: LIVE_FIXTURES_CACHE_CONTROL,
        bypassCache,
        cacheKeyUrl: canonicalUrl,
      },
      () => produceLiveFixturesResponse(bypassCache)
    );
    return response;
  }

  return produceLiveFixturesResponse(bypassCache);
}

export const onRequest = onRequestGet;
