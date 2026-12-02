import {
  PagesContext,
  ensureDb,
  errorResponse,
  getPublicCorsHeaders,
  handleOptionsRequest,
  jsonResponse,
} from '../../cf-lib/d1';
import { withPublicEdgeCache } from '../../cf-lib/cache';
import { mapSettingsRow } from './club-settings/index';
import { mapPlayerRow, PlayerRow } from './players/index';
import { mapStaffRow, StaffRow } from './staff/index';
import { mapSponsorRow, SponsorRow } from './sponsors/index';

const STATIC_SNAPSHOT_CACHE_CONTROL =
  'public, max-age=300, s-maxage=3600, stale-while-revalidate=86400';

export async function onRequestOptions(context: PagesContext) {
  return handleOptionsRequest(context.request, context.env, false);
}

export async function onRequestGet(context: PagesContext): Promise<Response> {
  const db = ensureDb(context.env);
  if (!db) {
    return errorResponse(
      'D1 database binding is unavailable.',
      503,
      getPublicCorsHeaders('no-store')
    );
  }

  const url = new URL(context.request.url);
  const bypassCache = url.searchParams.get('refresh') === '1';

  const { response } = await withPublicEdgeCache(
    {
      request: context.request,
      cacheControl: STATIC_SNAPSHOT_CACHE_CONTROL,
      bypassCache,
    },
    async () => {
      try {
        const [settingsRow, playersRes, staffRes, sponsorsRes] = await Promise.all([
          db
            .prepare(
              `SELECT id, name, short_name, nickname_json, founded,
                      stadium_json, colors_json, contact_json, socials_json, updated_at
               FROM club_settings
               WHERE id = ?
               LIMIT 1`
            )
            .bind('club')
            .first<Record<string, unknown>>(),
          db
            .prepare(
              `SELECT id, number, name, position, nationality, birth_year, appearances, goals,
                      is_captain, image, assists, clean_sheets, photo_url, created_at, updated_at
               FROM players
               ORDER BY number ASC, name ASC`
            )
            .all<PlayerRow>(),
          db
            .prepare(
              `SELECT id, name, role, department, nationality, photo_url, created_at, updated_at
               FROM staff
               ORDER BY created_at ASC, name ASC`
            )
            .all<StaffRow>(),
          db
            .prepare(
              `SELECT id, name, name_am, name_om, tier, tier_am, image_url, website_url,
                      description, description_am, active, display_order, created_at, updated_at
               FROM sponsors
               ORDER BY display_order ASC, created_at ASC`
            )
            .all<SponsorRow>(),
        ]);

        const clubInfo = settingsRow ? mapSettingsRow(settingsRow) : null;
        const players = (playersRes.results || []).map(mapPlayerRow);
        const staff = (staffRes.results || []).map(mapStaffRow);
        const sponsors = (sponsorsRes.results || []).map(mapSponsorRow);

        return jsonResponse(
          {
            success: true,
            configured: true,
            source: 'cloudflare-d1-edge',
            clubInfo,
            players,
            staff,
            sponsors,
            counts: {
              players: players.length,
              staff: staff.length,
              sponsors: sponsors.length,
            },
          },
          200,
          getPublicCorsHeaders(STATIC_SNAPSHOT_CACHE_CONTROL)
        );
      } catch (err: unknown) {
        const message =
          err instanceof Error ? err.message : 'Failed to load static club snapshot from D1.';
        return errorResponse(message, 500, getPublicCorsHeaders('no-store'));
      }
    }
  );

  return response;
}
