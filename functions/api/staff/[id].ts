import {
  PagesContext,
  cleanString,
  ensureDb,
  errorResponse,
  getAuthenticatedCorsHeaders,
  getPublicCorsHeaders,
  handleOptionsRequest,
  isValidId,
  jsonResponse,
  nowIso,
  parseRequestJson,
  sanitizeImageUrl,
} from '../../../cf-lib/d1';
import { requireAdminAuth } from '../../../cf-lib/firebaseAuth';
import { enforceApiRateLimit } from '../../../cf-lib/rateLimit';
import { invalidateEdgeCachePaths, withPublicEdgeCache } from '../../../cf-lib/cache';
import { StaffRow, mapStaffRow } from './index';

const VALID_DEPARTMENTS = new Set(['Coaching', 'Medical', 'Management']);
const STAFF_ITEM_CACHE_CONTROL = 'public, max-age=180, s-maxage=1800, stale-while-revalidate=3600';

export async function onRequestOptions(context: PagesContext<{ id: string }>) {
  return handleOptionsRequest(context.request, context.env, true);
}

export async function onRequestGet(context: PagesContext<{ id: string }>) {
  const id = context.params?.id;
  if (!isValidId(id)) {
    return errorResponse('Invalid staff ID.', 400, getPublicCorsHeaders('no-store'));
  }

  const db = ensureDb(context.env);
  if (!db) {
    return errorResponse('D1 database binding is unavailable.', 503, getPublicCorsHeaders('no-store'));
  }

  const url = new URL(context.request.url);
  const bypassCache = url.searchParams.get('refresh') === '1';

  const { response } = await withPublicEdgeCache(
    {
      request: context.request,
      cacheControl: STAFF_ITEM_CACHE_CONTROL,
      bypassCache,
    },
    async () => {
      try {
        const row = await db
          .prepare(
            `SELECT id, name, role, department, nationality, photo_url, created_at, updated_at
             FROM staff WHERE id = ? LIMIT 1`
          )
          .bind(id)
          .first<StaffRow>();

        if (!row) {
          return errorResponse('Staff member not found.', 404, getPublicCorsHeaders('no-store'));
        }

        return jsonResponse(
          { success: true, staffMember: mapStaffRow(row) },
          200,
          getPublicCorsHeaders(STAFF_ITEM_CACHE_CONTROL)
        );
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : 'Failed to load staff member.';
        return errorResponse(message, 500, getPublicCorsHeaders('no-store'));
      }
    }
  );

  return response;
}

async function handleUpdate(context: PagesContext<{ id: string }>) {
  const headers = getAuthenticatedCorsHeaders(context.request, context.env);
  const authResult = await requireAdminAuth(context.request, context.env);
  if (!authResult.ok) return authResult.response;

  const rateLimited = enforceApiRateLimit(context.request, 'staff-write', 60, 60_000, headers);
  if (rateLimited) return rateLimited;

  const id = context.params?.id;
  if (!isValidId(id)) {
    return errorResponse('Invalid staff ID.', 400, headers);
  }

  const db = ensureDb(context.env);
  if (!db) {
    return errorResponse('D1 database binding is unavailable.', 503, headers);
  }

  const parsed = await parseRequestJson<Record<string, unknown>>(context.request);
  if (!parsed.ok) {
    return errorResponse(parsed.error, parsed.status, headers);
  }
  const updates = parsed.data;

  try {
    const existing = await db
      .prepare(
        `SELECT id, name, role, department, nationality, photo_url, created_at, updated_at
         FROM staff WHERE id = ? LIMIT 1`
      )
      .bind(id)
      .first<StaffRow>();

    if (!existing) {
      return errorResponse('Staff member not found.', 404, headers);
    }

    const name =
      updates.name !== undefined ? cleanString(updates.name, 128) || existing.name : existing.name;
    const role =
      updates.role !== undefined ? cleanString(updates.role, 128) || existing.role : existing.role;
    const deptRaw =
      typeof updates.department === 'string' ? updates.department.trim() : existing.department;
    const department =
      deptRaw && VALID_DEPARTMENTS.has(deptRaw) ? deptRaw : existing.department || 'Coaching';
    const nationality =
      updates.nationality !== undefined
        ? cleanString(updates.nationality, 64) || existing.nationality
        : existing.nationality;
    let photoUrl = existing.photo_url;
    if (updates.photoUrl !== undefined) {
      const rawPhoto = cleanString(updates.photoUrl, 900000);
      if (!rawPhoto) {
        photoUrl = null;
      } else {
        const safePhoto = sanitizeImageUrl(rawPhoto, 900000);
        if (!safePhoto) {
          return errorResponse('Invalid staff photoUrl scheme or format.', 400, headers);
        }
        photoUrl = safePhoto;
      }
    }
    const updatedAt = nowIso();

    await db
      .prepare(
        `UPDATE staff SET
          name = ?,
          role = ?,
          department = ?,
          nationality = ?,
          photo_url = ?,
          updated_at = ?
         WHERE id = ?`
      )
      .bind(name, role, department, nationality, photoUrl, updatedAt, id)
      .run();

    const updatedRow = await db
      .prepare(
        `SELECT id, name, role, department, nationality, photo_url, created_at, updated_at
         FROM staff WHERE id = ? LIMIT 1`
      )
      .bind(id)
      .first<StaffRow>();

    await invalidateEdgeCachePaths(context.request.url, [
      '/api/staff',
      `/api/staff/${encodeURIComponent(id)}`,
      '/api/static-data.json',
    ]);

    return jsonResponse(
      { success: true, cacheInvalidated: true, staffMember: updatedRow ? mapStaffRow(updatedRow) : null },
      200,
      headers
    );
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Failed to update staff member.';
    return errorResponse(message, 500, headers);
  }
}

export async function onRequestPut(context: PagesContext<{ id: string }>) {
  return handleUpdate(context);
}

export async function onRequestPatch(context: PagesContext<{ id: string }>) {
  return handleUpdate(context);
}

export async function onRequestDelete(context: PagesContext<{ id: string }>) {
  const headers = getAuthenticatedCorsHeaders(context.request, context.env);
  const authResult = await requireAdminAuth(context.request, context.env);
  if (!authResult.ok) return authResult.response;

  const rateLimited = enforceApiRateLimit(context.request, 'staff-write', 60, 60_000, headers);
  if (rateLimited) return rateLimited;

  const id = context.params?.id;
  if (!isValidId(id)) {
    return errorResponse('Invalid staff ID.', 400, headers);
  }

  const db = ensureDb(context.env);
  if (!db) {
    return errorResponse('D1 database binding is unavailable.', 503, headers);
  }

  try {
    await db.prepare('DELETE FROM staff WHERE id = ?').bind(id).run();
    await invalidateEdgeCachePaths(context.request.url, [
      '/api/staff',
      `/api/staff/${encodeURIComponent(id)}`,
      '/api/static-data.json',
    ]);
    return jsonResponse({ success: true, cacheInvalidated: true, deletedId: id }, 200, headers);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Failed to delete staff member.';
    return errorResponse(message, 500, headers);
  }
}
