import {
  PagesContext,
  cleanString,
  ensureDb,
  errorResponse,
  executeBatch,
  getAuthenticatedCorsHeaders,
  getPublicCorsHeaders,
  handleOptionsRequest,
  isValidId,
  jsonResponse,
  nowIso,
  parseRequestJson,
  safeJsonParse,
  sanitizeImageUrl,
} from '../../../cf-lib/d1';
import { requireAdminAuth } from '../../../cf-lib/firebaseAuth';
import { enforceApiRateLimit } from '../../../cf-lib/rateLimit';
import { invalidateEdgeCachePaths, withPublicEdgeCache } from '../../../cf-lib/cache';
import { toProxiedBadgeUrl } from '../../../cf-lib/sportsdb';

const MATCHES_CACHE_CONTROL = 'public, max-age=60, s-maxage=120, stale-while-revalidate=300';

export interface MatchRow {
  id: string;
  competition: string | null;
  competition_name: string | null;
  match_date: string | null;
  kickoff_time: string | null;
  venue: string | null;
  home_team_json: string | null;
  away_team_json: string | null;
  status: string | null;
  score_json: string | null;
  halftime_score_json: string | null;
  round: string | null;
  attendance: string | null;
  referee: string | null;
  live_minute: number | null;
  live_period: string | null;
  live_events_json: string | null;
  scorers_json: string | null;
  summary: string | null;
  created_at: string | null;
  updated_at: string | null;
}

const VALID_STATUSES = new Set(['UPCOMING', 'LIVE', 'FINISHED', 'POSTPONED']);

export function mapMatchRow(row: MatchRow) {
  const homeTeam = safeJsonParse<{ id: string; name: string; isHalaba: boolean; logo?: string }>(
    row.home_team_json,
    {
      id: 'halaba',
      name: 'Halaba Ketema',
      isHalaba: true,
    }
  );
  const awayTeam = safeJsonParse<{ id: string; name: string; isHalaba: boolean; logo?: string }>(
    row.away_team_json,
    {
      id: 'away',
      name: 'Opponent',
      isHalaba: false,
    }
  );
  const score = safeJsonParse<{ home: number; away: number } | undefined>(row.score_json, undefined);
  const halftimeScore = safeJsonParse<{ home: number; away: number } | undefined>(
    row.halftime_score_json,
    undefined
  );
  const liveEvents = safeJsonParse<unknown[] | undefined>(row.live_events_json, undefined);
  const scorers = safeJsonParse<unknown[] | undefined>(row.scorers_json, undefined);

  if (homeTeam && typeof homeTeam.logo === 'string') {
    const proxiedHomeLogo = toProxiedBadgeUrl(homeTeam.logo);
    const safeHomeLogo = proxiedHomeLogo ? sanitizeImageUrl(proxiedHomeLogo, 512) || undefined : undefined;
    if (safeHomeLogo) {
      homeTeam.logo = safeHomeLogo;
    } else {
      delete homeTeam.logo;
    }
  }
  if (awayTeam && typeof awayTeam.logo === 'string') {
    const proxiedAwayLogo = toProxiedBadgeUrl(awayTeam.logo);
    const safeAwayLogo = proxiedAwayLogo ? sanitizeImageUrl(proxiedAwayLogo, 512) || undefined : undefined;
    if (safeAwayLogo) {
      awayTeam.logo = safeAwayLogo;
    } else {
      delete awayTeam.logo;
    }
  }

  return {
    id: row.id,
    competition: row.competition || 'ETHIOPIAN_PREMIER_LEAGUE',
    competitionName: row.competition_name || 'Ethiopian Premier League',
    date: row.match_date || '',
    kickoffTime: row.kickoff_time || '15:00',
    venue: row.venue || 'Hawassa University Stadium',
    homeTeam,
    awayTeam,
    status: row.status || 'UPCOMING',
    ...(score ? { score } : {}),
    ...(halftimeScore ? { halftimeScore } : {}),
    ...(row.round ? { round: row.round } : {}),
    ...(row.attendance ? { attendance: row.attendance } : {}),
    ...(row.referee ? { referee: row.referee } : {}),
    ...(typeof row.live_minute === 'number' ? { liveMinute: row.live_minute } : {}),
    ...(row.live_period ? { livePeriod: row.live_period } : {}),
    ...(Array.isArray(liveEvents) ? { liveEvents } : {}),
    ...(Array.isArray(scorers) ? { scorers } : {}),
    ...(row.summary ? { summary: row.summary } : {}),
  };
}

export function sanitizeMatchTeamPayload(
  rawTeam: unknown,
  label: 'homeTeam' | 'awayTeam'
): { ok: boolean; team?: { id: string; name: string; isHalaba: boolean; logo?: string }; error?: string } {
  if (!rawTeam || typeof rawTeam !== 'object' || Array.isArray(rawTeam)) {
    return { ok: false, error: `${label} object is required.` };
  }
  const obj = rawTeam as Record<string, unknown>;
  const name = cleanString(obj.name, 160);
  if (!name) {
    return { ok: false, error: `${label}.name is required.` };
  }
  const idRaw = cleanString(obj.id, 64);
  const id = idRaw && isValidId(idRaw) ? idRaw : label === 'homeTeam' ? 'halaba' : 'away';
  const isHalaba = Boolean(obj.isHalaba) || id === 'halaba' || name.toLowerCase().includes('halaba');

  const rawLogo = cleanString(obj.logo, 900000);
  let logo: string | undefined;
  if (rawLogo) {
    const proxied = toProxiedBadgeUrl(rawLogo);
    const safeLogo = sanitizeImageUrl(proxied, 900000);
    if (!safeLogo) {
      return { ok: false, error: `Invalid ${label}.logo URL scheme or format.` };
    }
    logo = safeLogo;
  }

  return {
    ok: true,
    team: {
      id,
      name,
      isHalaba,
      ...(logo ? { logo } : {}),
    },
  };
}

function validateMatchPayload(input: Record<string, unknown>, requireId = false) {
  const id = typeof input.id === 'string' && input.id.trim()
    ? input.id.trim()
    : `match-${Date.now()}`;

  if (requireId && !isValidId(id)) {
    return { ok: false as const, error: 'Invalid match ID format.' };
  }
  if (!isValidId(id)) {
    return { ok: false as const, error: 'Invalid match ID format.' };
  }

  const date = cleanString(input.date, 32);
  if (!date) {
    return { ok: false as const, error: 'Match date is required.' };
  }

  const homeTeamValidated = sanitizeMatchTeamPayload(input.homeTeam, 'homeTeam');
  if (!homeTeamValidated.ok) {
    return { ok: false as const, error: homeTeamValidated.error };
  }
  const awayTeamValidated = sanitizeMatchTeamPayload(input.awayTeam, 'awayTeam');
  if (!awayTeamValidated.ok) {
    return { ok: false as const, error: awayTeamValidated.error };
  }

  const statusRaw = typeof input.status === 'string' ? input.status.trim().toUpperCase() : 'UPCOMING';
  const status = VALID_STATUSES.has(statusRaw) ? statusRaw : 'UPCOMING';

  const score =
    input.score && typeof input.score === 'object' && !Array.isArray(input.score)
      ? JSON.stringify(input.score)
      : null;
  const halftimeScore =
    input.halftimeScore && typeof input.halftimeScore === 'object' && !Array.isArray(input.halftimeScore)
      ? JSON.stringify(input.halftimeScore)
      : null;
  const liveEvents = Array.isArray(input.liveEvents) ? JSON.stringify(input.liveEvents) : null;
  const scorers = Array.isArray(input.scorers) ? JSON.stringify(input.scorers) : null;

  return {
    ok: true as const,
    record: {
      id,
      competition: cleanString(input.competition, 128) || 'ETHIOPIAN_PREMIER_LEAGUE',
      competition_name: cleanString(input.competitionName, 256) || 'Ethiopian Premier League',
      match_date: date,
      kickoff_time: cleanString(input.kickoffTime, 32) || '15:00',
      venue: cleanString(input.venue, 256) || 'Halaba Stadium, Halaba Kulito',
      home_team_json: JSON.stringify(homeTeamValidated.team),
      away_team_json: JSON.stringify(awayTeamValidated.team),
      status,
      score_json: score,
      halftime_score_json: halftimeScore,
      round: cleanString(input.round, 128) || null,
      attendance: cleanString(input.attendance, 64) || null,
      referee: cleanString(input.referee, 128) || null,
      live_minute:
        typeof input.liveMinute === 'number' && Number.isFinite(input.liveMinute)
          ? Math.max(0, Math.min(150, Math.trunc(input.liveMinute)))
          : null,
      live_period: cleanString(input.livePeriod, 16) || null,
      live_events_json: liveEvents,
      scorers_json: scorers,
      summary: cleanString(input.summary, 4000) || null,
    },
  };
}

export async function onRequestOptions(context: PagesContext) {
  return handleOptionsRequest(context.request, context.env, true);
}

export async function onRequestGet(context: PagesContext) {
  const db = ensureDb(context.env);
  if (!db) {
    return errorResponse('D1 database binding is unavailable.', 503, getPublicCorsHeaders('no-store'));
  }

  const url = new URL(context.request.url);
  const bypassCache = url.searchParams.get('refresh') === '1';

  const { response } = await withPublicEdgeCache(
    {
      request: context.request,
      cacheControl: MATCHES_CACHE_CONTROL,
      bypassCache,
    },
    async () => {
      try {
        const res = await db
          .prepare(
            `SELECT id, competition, competition_name, match_date, kickoff_time, venue,
                    home_team_json, away_team_json, status, score_json, halftime_score_json,
                    round, attendance, referee, live_minute, live_period,
                    live_events_json, scorers_json, summary, created_at, updated_at
             FROM matches
             ORDER BY match_date ASC, kickoff_time ASC`
          )
          .all<MatchRow>();

        const matches = (res.results || []).map(mapMatchRow);

        return jsonResponse(
          {
            success: true,
            source: 'cloudflare-d1',
            count: matches.length,
            matches,
          },
          200,
          getPublicCorsHeaders(MATCHES_CACHE_CONTROL)
        );
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : 'Failed to load matches from D1.';
        return errorResponse(message, 500, getPublicCorsHeaders('no-store'));
      }
    }
  );

  return response;
}

type ValidatedMatchRecord = {
  id: string;
  competition: string;
  competition_name: string;
  match_date: string;
  kickoff_time: string;
  venue: string;
  home_team_json: string;
  away_team_json: string;
  status: string;
  score_json: string | null;
  halftime_score_json: string | null;
  round: string | null;
  attendance: string | null;
  referee: string | null;
  live_minute: number | null;
  live_period: string | null;
  live_events_json: string | null;
  scorers_json: string | null;
  summary: string | null;
};

function normalizeMatchSignature(
  dateStr: string | null | undefined,
  homeTeamJson: string | null | undefined,
  awayTeamJson: string | null | undefined
): string | null {
  const datePart = String(dateStr || '').trim().slice(0, 10);
  if (!datePart) return null;
  const h = safeJsonParse<Record<string, unknown>>(homeTeamJson, {});
  const a = safeJsonParse<Record<string, unknown>>(awayTeamJson, {});
  const hKey = String(h?.id || h?.name || '').trim().toLowerCase();
  const aKey = String(a?.id || a?.name || '').trim().toLowerCase();
  if (!hKey || !aKey) return null;
  return `${datePart}::${hKey}::${aKey}`;
}

function stableJsonNormalize(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const parsed = safeJsonParse<unknown>(raw, null);
  if (parsed === null) return String(raw);
  return JSON.stringify(parsed);
}

function isMatchRecordEqualToExisting(existing: MatchRow, incoming: ValidatedMatchRecord): boolean {
  const effectiveScore = incoming.score_json === null ? existing.score_json : incoming.score_json;
  const effectiveHt =
    incoming.halftime_score_json === null ? existing.halftime_score_json : incoming.halftime_score_json;
  const effectiveRound = incoming.round === null ? existing.round : incoming.round;
  const effectiveAttendance = incoming.attendance === null ? existing.attendance : incoming.attendance;
  const effectiveReferee = incoming.referee === null ? existing.referee : incoming.referee;
  const effectiveLiveMinute = incoming.live_minute === null ? existing.live_minute : incoming.live_minute;
  const effectiveLivePeriod = incoming.live_period === null ? existing.live_period : incoming.live_period;
  const effectiveLiveEvents =
    incoming.live_events_json === null ? existing.live_events_json : incoming.live_events_json;
  const effectiveScorers = incoming.scorers_json === null ? existing.scorers_json : incoming.scorers_json;
  const effectiveSummary = incoming.summary === null ? existing.summary : incoming.summary;

  return (
    (existing.competition || '') === (incoming.competition || '') &&
    (existing.competition_name || '') === (incoming.competition_name || '') &&
    (existing.match_date || '') === (incoming.match_date || '') &&
    (existing.kickoff_time || '') === (incoming.kickoff_time || '') &&
    (existing.venue || '') === (incoming.venue || '') &&
    stableJsonNormalize(existing.home_team_json) === stableJsonNormalize(incoming.home_team_json) &&
    stableJsonNormalize(existing.away_team_json) === stableJsonNormalize(incoming.away_team_json) &&
    (existing.status || 'UPCOMING') === (incoming.status || 'UPCOMING') &&
    stableJsonNormalize(existing.score_json) === stableJsonNormalize(effectiveScore) &&
    stableJsonNormalize(existing.halftime_score_json) === stableJsonNormalize(effectiveHt) &&
    (existing.round || null) === (effectiveRound || null) &&
    (existing.attendance || null) === (effectiveAttendance || null) &&
    (existing.referee || null) === (effectiveReferee || null) &&
    (existing.live_minute ?? null) === (effectiveLiveMinute ?? null) &&
    (existing.live_period || null) === (effectiveLivePeriod || null) &&
    stableJsonNormalize(existing.live_events_json) === stableJsonNormalize(effectiveLiveEvents) &&
    stableJsonNormalize(existing.scorers_json) === stableJsonNormalize(effectiveScorers) &&
    (existing.summary || null) === (effectiveSummary || null)
  );
}

export async function onRequestPost(context: PagesContext) {
  const headers = getAuthenticatedCorsHeaders(context.request, context.env);
  const authResult = await requireAdminAuth(context.request, context.env);
  if (!authResult.ok) return authResult.response;

  const rateLimited = enforceApiRateLimit(context.request, 'matches-write', 60, 60_000, headers);
  if (rateLimited) return rateLimited;

  const db = ensureDb(context.env);
  if (!db) {
    return errorResponse('D1 database binding is unavailable.', 503, headers);
  }

  const parsedBody = await parseRequestJson<Record<string, unknown>>(context.request);
  if (!parsedBody.ok) {
    return errorResponse(parsedBody.error, parsedBody.status, headers);
  }

  const body = parsedBody.data;
  const timestamp = nowIso();

  try {
    // Support batch synchronization of SportsDB fixtures by authenticated admins
    if (body.action === 'bulkSync' && Array.isArray(body.matches)) {
      const items = body.matches.slice(0, 100);
      const validRecords = [];
      for (const item of items) {
        if (!item || typeof item !== 'object') continue;
        const validated = validateMatchPayload(item as Record<string, unknown>, true);
        if (!validated.ok) {
          return errorResponse(validated.error, 400, headers);
        }
        validRecords.push(validated.record);
      }

      if (validRecords.length === 0) {
        return jsonResponse({ success: true, synced: 0, skippedUnchanged: 0, matches: [] }, 200, headers);
      }

      // Deduplicate incoming records by ID and fixture signature (date + home + away)
      const dedupById = new Map<string, ValidatedMatchRecord>();
      const seenIncomingSigs = new Set<string>();
      for (const rec of validRecords) {
        if (dedupById.has(rec.id)) continue;
        const sig = normalizeMatchSignature(rec.match_date, rec.home_team_json, rec.away_team_json);
        if (sig && seenIncomingSigs.has(sig)) continue;
        if (sig) seenIncomingSigs.add(sig);
        dedupById.set(rec.id, rec);
      }
      const uniqueIncoming = Array.from(dedupById.values());

      // Inspect existing matches in D1 so we never write unchanged rows or create duplicate fixtures
      const existingRes = await db
        .prepare(
          `SELECT id, competition, competition_name, match_date, kickoff_time, venue,
                  home_team_json, away_team_json, status, score_json, halftime_score_json,
                  round, attendance, referee, live_minute, live_period,
                  live_events_json, scorers_json, summary, created_at, updated_at
           FROM matches`
        )
        .all<MatchRow>();

      const existingById = new Map<string, MatchRow>();
      const existingBySig = new Map<string, MatchRow>();
      for (const row of existingRes.results || []) {
        existingById.set(row.id, row);
        const sig = normalizeMatchSignature(row.match_date, row.home_team_json, row.away_team_json);
        if (sig && !existingBySig.has(sig)) {
          existingBySig.set(sig, row);
        }
      }

      const recordsToWrite: ValidatedMatchRecord[] = [];
      for (const rec of uniqueIncoming) {
        const directMatch = existingById.get(rec.id);
        if (directMatch) {
          if (!isMatchRecordEqualToExisting(directMatch, rec)) {
            recordsToWrite.push(rec);
          }
          continue;
        }
        const sig = normalizeMatchSignature(rec.match_date, rec.home_team_json, rec.away_team_json);
        const sameFixtureExisting = sig ? existingBySig.get(sig) : undefined;
        if (sameFixtureExisting) {
          // Update the canonical existing row ID instead of inserting a duplicate match row
          const targetRec = { ...rec, id: sameFixtureExisting.id };
          if (!isMatchRecordEqualToExisting(sameFixtureExisting, targetRec)) {
            recordsToWrite.push(targetRec);
          }
          continue;
        }
        recordsToWrite.push(rec);
      }

      if (recordsToWrite.length === 0) {
        return jsonResponse(
          {
            success: true,
            synced: 0,
            skippedUnchanged: uniqueIncoming.length,
            unchanged: true,
          },
          200,
          headers
        );
      }

      const stmt = db.prepare(
        `INSERT INTO matches (
          id, competition, competition_name, match_date, kickoff_time, venue,
          home_team_json, away_team_json, status, score_json, halftime_score_json,
          round, attendance, referee, live_minute, live_period,
          live_events_json, scorers_json, summary, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          competition = excluded.competition,
          competition_name = excluded.competition_name,
          match_date = excluded.match_date,
          kickoff_time = excluded.kickoff_time,
          venue = excluded.venue,
          home_team_json = excluded.home_team_json,
          away_team_json = excluded.away_team_json,
          status = excluded.status,
          score_json = COALESCE(excluded.score_json, matches.score_json),
          halftime_score_json = COALESCE(excluded.halftime_score_json, matches.halftime_score_json),
          round = COALESCE(excluded.round, matches.round),
          attendance = COALESCE(excluded.attendance, matches.attendance),
          referee = COALESCE(excluded.referee, matches.referee),
          live_minute = COALESCE(excluded.live_minute, matches.live_minute),
          live_period = COALESCE(excluded.live_period, matches.live_period),
          live_events_json = COALESCE(excluded.live_events_json, matches.live_events_json),
          scorers_json = COALESCE(excluded.scorers_json, matches.scorers_json),
          summary = COALESCE(excluded.summary, matches.summary),
          updated_at = excluded.updated_at`
      );

      const statements = recordsToWrite.map((r) =>
        stmt.bind(
          r.id,
          r.competition,
          r.competition_name,
          r.match_date,
          r.kickoff_time,
          r.venue,
          r.home_team_json,
          r.away_team_json,
          r.status,
          r.score_json,
          r.halftime_score_json,
          r.round,
          r.attendance,
          r.referee,
          r.live_minute,
          r.live_period,
          r.live_events_json,
          r.scorers_json,
          r.summary,
          timestamp,
          timestamp
        )
      );

      await executeBatch(db, statements);
      await invalidateEdgeCachePaths(context.request.url, [
        '/api/matches',
        ...recordsToWrite.map((r) => `/api/matches/${encodeURIComponent(r.id)}`),
      ]);

      return jsonResponse(
        {
          success: true,
          synced: recordsToWrite.length,
          skippedUnchanged: uniqueIncoming.length - recordsToWrite.length,
          cacheInvalidated: true,
        },
        200,
        headers
      );
    }

    const validated = validateMatchPayload(body, false);
    if (!validated.ok) {
      return errorResponse(validated.error, 400, headers);
    }
    const r = validated.record;

    await db
      .prepare(
        `INSERT INTO matches (
          id, competition, competition_name, match_date, kickoff_time, venue,
          home_team_json, away_team_json, status, score_json, halftime_score_json,
          round, attendance, referee, live_minute, live_period,
          live_events_json, scorers_json, summary, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          competition = excluded.competition,
          competition_name = excluded.competition_name,
          match_date = excluded.match_date,
          kickoff_time = excluded.kickoff_time,
          venue = excluded.venue,
          home_team_json = excluded.home_team_json,
          away_team_json = excluded.away_team_json,
          status = excluded.status,
          score_json = excluded.score_json,
          halftime_score_json = excluded.halftime_score_json,
          round = excluded.round,
          attendance = excluded.attendance,
          referee = excluded.referee,
          live_minute = excluded.live_minute,
          live_period = excluded.live_period,
          live_events_json = excluded.live_events_json,
          scorers_json = excluded.scorers_json,
          summary = excluded.summary,
          updated_at = excluded.updated_at`
      )
      .bind(
        r.id,
        r.competition,
        r.competition_name,
        r.match_date,
        r.kickoff_time,
        r.venue,
        r.home_team_json,
        r.away_team_json,
        r.status,
        r.score_json,
        r.halftime_score_json,
        r.round,
        r.attendance,
        r.referee,
        r.live_minute,
        r.live_period,
        r.live_events_json,
        r.scorers_json,
        r.summary,
        timestamp,
        timestamp
      )
      .run();

    const saved = await db
      .prepare(
        `SELECT id, competition, competition_name, match_date, kickoff_time, venue,
                home_team_json, away_team_json, status, score_json, halftime_score_json,
                round, attendance, referee, live_minute, live_period,
                live_events_json, scorers_json, summary, created_at, updated_at
         FROM matches WHERE id = ? LIMIT 1`
      )
      .bind(r.id)
      .first<MatchRow>();

    await invalidateEdgeCachePaths(context.request.url, [
      '/api/matches',
      `/api/matches/${encodeURIComponent(r.id)}`,
    ]);

    return jsonResponse(
      {
        success: true,
        cacheInvalidated: true,
        match: saved ? mapMatchRow(saved) : null,
      },
      201,
      headers
    );
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Failed to save match to D1.';
    return errorResponse(message, 500, headers);
  }
}
