/**
 * HALABA City FC — Security Hardening Verification Suite
 *
 * Uses Node's built-in SQLite (`node:sqlite`), WebCrypto RS256 test JWTs,
 * real Cloudflare Pages Functions handlers, and frontend utility validators
 * to verify all authentication, authorization, input validation, rate limiting,
 * CORS, header, and file-upload hardening controls with zero external network calls.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  CloudflareEnv,
  D1Database,
  D1PreparedStatement,
  D1Result,
  PagesContext,
  getAuthenticatedCorsHeaders,
  parseRequestJson,
  resolveAllowedOrigin,
} from '../cf-lib/d1';
import { clearRateLimitBuckets, enforceApiRateLimit } from '../cf-lib/rateLimit';
import {
  DEFAULT_COMPETITION,
  DEFAULT_SEASON,
  onRequestGet as standingsGet,
  onRequestPut as standingsPut,
} from '../functions/api/standings/index';
import {
  mapPlayerRow,
  onRequestPost as playersPost,
} from '../functions/api/players/index';
import {
  mapStaffRow,
  onRequestPost as staffPost,
} from '../functions/api/staff/index';
import {
  mapNewsRow,
  onRequestPost as newsPost,
} from '../functions/api/news/index';
import {
  mapProductRow,
  onRequestPost as productsPost,
} from '../functions/api/products/index';
import {
  mapMatchRow,
  onRequestPost as matchesPost,
} from '../functions/api/matches/index';
import { mapSponsorRow } from '../functions/api/sponsors/index';
import {
  getSafeCheckoutRedirectUrl,
  getSafeExternalUrl,
  getSafeImageUrl,
} from '../src/utils/url';
import { detectImageMagicType } from '../src/utils/fileUpload';

class HardeningSqliteD1Database implements D1Database {
  sqlite: DatabaseSync;

  constructor() {
    this.sqlite = new DatabaseSync(':memory:');
    this.sqlite.exec(`
      CREATE TABLE players (
        id TEXT PRIMARY KEY,
        number INTEGER,
        name TEXT NOT NULL,
        position TEXT NOT NULL,
        nationality TEXT,
        birth_year INTEGER,
        appearances INTEGER DEFAULT 0,
        goals INTEGER DEFAULT 0,
        is_captain INTEGER DEFAULT 0,
        image TEXT,
        assists INTEGER DEFAULT 0,
        clean_sheets INTEGER DEFAULT 0,
        photo_url TEXT,
        created_at TEXT,
        updated_at TEXT
      );

      CREATE TABLE staff (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        role TEXT NOT NULL,
        department TEXT NOT NULL,
        nationality TEXT,
        photo_url TEXT,
        created_at TEXT,
        updated_at TEXT
      );

      CREATE TABLE sponsors (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        name_am TEXT,
        name_om TEXT,
        tier TEXT,
        tier_am TEXT,
        image_url TEXT,
        website_url TEXT,
        description TEXT,
        description_am TEXT,
        active INTEGER DEFAULT 1,
        display_order INTEGER DEFAULT 10,
        created_at TEXT,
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
        is_featured INTEGER DEFAULT 0,
        read_time TEXT,
        created_at TEXT,
        updated_at TEXT
      );

      CREATE TABLE products (
        id TEXT PRIMARY KEY,
        name_json TEXT,
        description_json TEXT,
        price REAL,
        image_url TEXT,
        available_sizes_json TEXT,
        category TEXT,
        in_stock INTEGER DEFAULT 1,
        featured INTEGER DEFAULT 0,
        created_at TEXT,
        updated_at TEXT
      );

      CREATE TABLE matches (
        id TEXT PRIMARY KEY,
        competition TEXT NOT NULL,
        competition_name TEXT NOT NULL,
        match_date TEXT NOT NULL,
        kickoff_time TEXT,
        venue TEXT,
        home_team_json TEXT NOT NULL,
        away_team_json TEXT NOT NULL,
        status TEXT NOT NULL,
        score_json TEXT,
        halftime_score_json TEXT,
        round TEXT,
        attendance TEXT,
        referee TEXT,
        live_minute INTEGER,
        live_period TEXT,
        live_events_json TEXT,
        scorers_json TEXT,
        summary TEXT,
        created_at TEXT,
        updated_at TEXT
      );

      CREATE TABLE standings (
        id TEXT PRIMARY KEY,
        competition TEXT NOT NULL,
        season TEXT NOT NULL,
        position INTEGER NOT NULL,
        team_id TEXT,
        team_name TEXT NOT NULL,
        played INTEGER NOT NULL DEFAULT 0,
        won INTEGER NOT NULL DEFAULT 0,
        drawn INTEGER NOT NULL DEFAULT 0,
        lost INTEGER NOT NULL DEFAULT 0,
        goals_for INTEGER NOT NULL DEFAULT 0,
        goals_against INTEGER NOT NULL DEFAULT 0,
        goal_difference INTEGER NOT NULL DEFAULT 0,
        points INTEGER NOT NULL DEFAULT 0,
        form_json TEXT,
        is_halaba INTEGER NOT NULL DEFAULT 0,
        badge_url TEXT,
        updated_at TEXT,
        UNIQUE(competition, season, team_id)
      );

      CREATE TABLE standings_settings (
        competition TEXT NOT NULL,
        season TEXT NOT NULL,
        update_mode TEXT NOT NULL DEFAULT 'automatic' CHECK(update_mode IN ('automatic','manual')),
        updated_by TEXT,
        updated_at TEXT,
        PRIMARY KEY(competition, season)
      );

      CREATE TABLE standings_history (
        id TEXT PRIMARY KEY,
        competition TEXT NOT NULL,
        season TEXT NOT NULL,
        standings_json TEXT NOT NULL,
        changed_by TEXT,
        change_reason TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE club_settings (
        id TEXT PRIMARY KEY DEFAULT 'club',
        name TEXT NOT NULL,
        short_name TEXT NOT NULL,
        nickname_json TEXT NOT NULL,
        founded INTEGER NOT NULL,
        stadium_json TEXT NOT NULL,
        colors_json TEXT NOT NULL,
        contact_json TEXT NOT NULL,
        socials_json TEXT NOT NULL,
        updated_at TEXT
      );
    `);
  }

  prepare(query: string): D1PreparedStatement {
    const sqlite = this.sqlite;
    const makeStmt = (
      boundValues: unknown[]
    ): D1PreparedStatement & { _execute: () => D1Result<any> } => {
      const executeRun = (): D1Result<any> => {
        const compiled = sqlite.prepare(query);
        const info = compiled.run(...(boundValues as any[]));
        return {
          success: true,
          results: [],
          meta: {
            changes: Number(info.changes),
            last_row_id: Number(info.lastInsertRowid),
          },
        };
      };

      return {
        _execute: executeRun,
        bind: (...values: unknown[]) => makeStmt(values),
        first: async <T = Record<string, unknown>>(colName?: string): Promise<T | null> => {
          const compiled = sqlite.prepare(query);
          const row = compiled.get(...(boundValues as any[])) as Record<string, unknown> | undefined;
          if (!row) return null;
          if (colName) return (row[colName] as T) ?? null;
          return row as T;
        },
        run: async <T = Record<string, unknown>>(): Promise<D1Result<T>> => executeRun() as D1Result<T>,
        all: async <T = Record<string, unknown>>(): Promise<D1Result<T>> => {
          const compiled = sqlite.prepare(query);
          const rows = compiled.all(...(boundValues as any[])) as T[];
          return { success: true, results: rows, meta: {} };
        },
      };
    };

    return makeStmt([]);
  }

  async batch<T = Record<string, unknown>>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> {
    this.sqlite.exec('BEGIN IMMEDIATE');
    try {
      const results: D1Result<T>[] = [];
      for (const stmt of statements) {
        results.push(await stmt.run<T>());
      }
      this.sqlite.exec('COMMIT');
      return results;
    } catch (err) {
      this.sqlite.exec('ROLLBACK');
      throw err;
    }
  }
}

function toBase64Url(input: Uint8Array | string): string {
  const buf = typeof input === 'string' ? Buffer.from(input, 'utf8') : Buffer.from(input);
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

async function createTestFirebaseJwtTools() {
  const keyPair = await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify']
  );

  const publicJwk = (await crypto.subtle.exportKey('jwk', keyPair.publicKey)) as Record<string, unknown>;
  const kid = 'hardening-test-kid-1';

  async function signToken(opts: {
    email: string;
    uid: string;
    admin: boolean;
    role: string;
  }): Promise<string> {
    const nowSec = Math.floor(Date.now() / 1000);
    const header = toBase64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid }));
    const payload = toBase64Url(
      JSON.stringify({
        aud: 'halabafc',
        iss: 'https://securetoken.google.com/halabafc',
        sub: opts.uid,
        uid: opts.uid,
        email: opts.email,
        email_verified: true,
        admin: opts.admin,
        role: opts.role,
        iat: nowSec - 10,
        auth_time: nowSec - 10,
        exp: nowSec + 3600,
      })
    );
    const signingInput = new TextEncoder().encode(`${header}.${payload}`);
    const sigBuffer = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', keyPair.privateKey, signingInput);
    return `${header}.${payload}.${toBase64Url(new Uint8Array(sigBuffer))}`;
  }

  return {
    jwksPayload: {
      keys: [
        {
          kid,
          kty: 'RSA',
          alg: 'RS256',
          use: 'sig',
          n: publicJwk.n,
          e: publicJwk.e,
        },
      ],
    },
    signToken,
  };
}

function makeCtx<TParams extends Record<string, string> = Record<string, string>>(
  request: Request,
  db: D1Database,
  params = {} as TParams
): PagesContext<TParams> {
  const env: CloudflareEnv = {
    DB: db,
    FIREBASE_PROJECT_ID: 'halabafc',
  };
  return { request, env, params };
}

async function runTests() {
  let passed = 0;
  let total = 0;

  async function test(name: string, fn: () => Promise<void> | void) {
    total += 1;
    clearRateLimitBuckets();
    await fn();
    passed += 1;
    console.log(`\x1b[32m[PASS]\x1b[0m [${passed}] ${name}`);
  }

  const jwtTools = await createTestFirebaseJwtTools();
  const adminToken = await jwtTools.signToken({
    email: 'admin@halabafc.et',
    uid: 'admin-uid-1',
    admin: true,
    role: 'admin',
  });
  const regularUserToken = await jwtTools.signToken({
    email: 'supporter@example.com',
    uid: 'user-uid-2',
    admin: false,
    role: 'member',
  });

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input.toString();
    if (url.includes('securetoken@system.gserviceaccount.com')) {
      return new Response(JSON.stringify(jwtTools.jwksPayload), {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
          'Cache-Control': 'public, max-age=3600',
        },
      });
    }
    throw new Error(`Unexpected external fetch blocked during hardening verification: ${url}`);
  };

  try {
    console.log('\n=================================================================');
    console.log('HALABA CITY FC — SECURITY HARDENING VERIFICATION TEST SUITE');
    console.log('=================================================================\n');

    await test('CORS origin allowlist allows halabacitysc.com & halaba-fc.pages.dev and blocks evil.example', async () => {
      const db = new HardeningSqliteD1Database();
      const env: CloudflareEnv = { DB: db };

      const apexReq = new Request('https://halaba-fc.pages.dev/api/players', {
        headers: { Origin: 'https://halabacitysc.com' },
      });
      const wwwReq = new Request('https://halaba-fc.pages.dev/api/players', {
        headers: { Origin: 'https://www.halabacitysc.com' },
      });
      const evilReq = new Request('https://halaba-fc.pages.dev/api/players', {
        headers: { Origin: 'https://evil.example' },
      });

      assert.equal(resolveAllowedOrigin(apexReq, env), 'https://halabacitysc.com');
      assert.equal(resolveAllowedOrigin(wwwReq, env), 'https://www.halabacitysc.com');
      assert.equal(resolveAllowedOrigin(evilReq, env), null);

      const evilHeaders = getAuthenticatedCorsHeaders(evilReq, env);
      assert.equal(evilHeaders['Access-Control-Allow-Origin'], undefined);
      assert.equal(evilHeaders['X-Content-Type-Options'], 'nosniff');
    });

    await test('parseRequestJson rejects payloads > 2MB (both Content-Length and chunked body) with 413', async () => {
      const headerOversizeReq = new Request('https://halaba-fc.pages.dev/api/news', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': String(3 * 1024 * 1024),
        },
        body: JSON.stringify({ ok: true }),
      });
      const resHeader = await parseRequestJson(headerOversizeReq);
      assert.equal(resHeader.ok, false);
      if (!resHeader.ok) {
        assert.equal(resHeader.status, 413);
      }

      const oversizedString = 'A'.repeat(2 * 1024 * 1024 + 512);
      const actualOversizeReq = new Request('https://halaba-fc.pages.dev/api/news', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ data: oversizedString }),
      });
      const resActual = await parseRequestJson(actualOversizeReq);
      assert.equal(resActual.ok, false);
      if (!resActual.ok) {
        assert.equal(resActual.status, 413);
      }

      const normalReq = new Request('https://halaba-fc.pages.dev/api/news', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ hello: 'halaba' }),
      });
      const resNormal = await parseRequestJson<{ hello: string }>(normalReq);
      assert.equal(resNormal.ok, true);
      if (resNormal.ok) {
        assert.equal(resNormal.data.hello, 'halaba');
      }
    });

    await test('GET /api/standings keeps public table open while gating ?includeHistory=1 behind admin auth', async () => {
      const db = new HardeningSqliteD1Database();
      db.sqlite
        .prepare(
          `INSERT INTO standings (id, competition, season, position, team_id, team_name, played, won, drawn, lost, goals_for, goals_against, goal_difference, points, is_halaba, updated_at)
           VALUES (?, ?, ?, 1, 'halaba', 'HALABA City FC', 10, 7, 2, 1, 18, 6, 12, 23, 1, '2026-10-01T00:00:00Z')`
        )
        .run(`${DEFAULT_COMPETITION}::${DEFAULT_SEASON}::halaba`, DEFAULT_COMPETITION, DEFAULT_SEASON);
      db.sqlite
        .prepare(
          `INSERT INTO standings_history (id, competition, season, standings_json, changed_by, change_reason, created_at)
           VALUES ('sh-1', ?, ?, '[]', 'admin@halabafc.et', 'manual_edit', '2026-10-01T00:00:00Z')`
        )
        .run(DEFAULT_COMPETITION, DEFAULT_SEASON);

      const publicRes = await standingsGet(
        makeCtx(new Request('https://halaba-fc.pages.dev/api/standings'), db)
      );
      assert.equal(publicRes.status, 200);
      assert.equal(publicRes.headers.get('X-Content-Type-Options'), 'nosniff');
      const publicJson = (await publicRes.json()) as any;
      assert.equal(publicJson.standings.length, 1);
      assert.equal(publicJson.history, undefined);

      const unauthHistoryRes = await standingsGet(
        makeCtx(new Request('https://halaba-fc.pages.dev/api/standings?includeHistory=1'), db)
      );
      assert.equal(unauthHistoryRes.status, 401);

      const nonAdminHistoryRes = await standingsGet(
        makeCtx(
          new Request('https://halaba-fc.pages.dev/api/standings?includeHistory=1', {
            headers: { Authorization: `Bearer ${regularUserToken}` },
          }),
          db
        )
      );
      assert.equal(nonAdminHistoryRes.status, 403);

      const adminHistoryRes = await standingsGet(
        makeCtx(
          new Request('https://halaba-fc.pages.dev/api/standings?includeHistory=1', {
            headers: { Authorization: `Bearer ${adminToken}` },
          }),
          db
        )
      );
      assert.equal(adminHistoryRes.status, 200);
      const adminHistoryJson = (await adminHistoryRes.json()) as any;
      assert.equal(adminHistoryJson.history.length, 1);
      assert.equal(adminHistoryJson.history[0].changedBy, 'admin@halabafc.et');
    });

    await test('Protected write endpoints reject unauthenticated (401) and non-admin user tokens (403)', async () => {
      const db = new HardeningSqliteD1Database();

      for (const [name, handler] of [
        ['playersPost', playersPost],
        ['staffPost', staffPost],
        ['newsPost', newsPost],
        ['productsPost', productsPost],
        ['matchesPost', matchesPost],
      ] as const) {
        const unauthRes = await handler(
          makeCtx(
            new Request(`https://halaba-fc.pages.dev/api/${name}`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({}),
            }),
            db
          )
        );
        assert.equal(unauthRes.status, 401, `${name} must return 401 without auth`);

        const nonAdminRes = await handler(
          makeCtx(
            new Request(`https://halaba-fc.pages.dev/api/${name}`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${regularUserToken}`,
              },
              body: JSON.stringify({}),
            }),
            db
          )
        );
        assert.equal(nonAdminRes.status, 403, `${name} must return 403 for non-admin user`);
      }
    });

    await test('Malicious javascript:, data:text/html, and SVG URLs are rejected (400) across API mutations', async () => {
      const db = new HardeningSqliteD1Database();
      const adminHeaders = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      };

      const badPlayer = await playersPost(
        makeCtx(
          new Request('https://halaba-fc.pages.dev/api/players', {
            method: 'POST',
            headers: adminHeaders,
            body: JSON.stringify({
              id: 'p-xss',
              name: 'Test Player',
              photoUrl: 'javascript:alert(1)',
            }),
          }),
          db
        )
      );
      assert.equal(badPlayer.status, 400);

      const badStaff = await staffPost(
        makeCtx(
          new Request('https://halaba-fc.pages.dev/api/staff', {
            method: 'POST',
            headers: adminHeaders,
            body: JSON.stringify({
              id: 's-xss',
              name: 'Coach Test',
              role: 'Head Coach',
              photoUrl: 'data:text/html,<script>alert(1)</script>',
            }),
          }),
          db
        )
      );
      assert.equal(badStaff.status, 400);

      const badNews = await newsPost(
        makeCtx(
          new Request('https://halaba-fc.pages.dev/api/news', {
            method: 'POST',
            headers: adminHeaders,
            body: JSON.stringify({
              id: 'n-xss',
              title: { en: 'Match Day' },
              summary: { en: 'Preview' },
              content: { en: 'Full story' },
              imageUrl: 'data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+',
            }),
          }),
          db
        )
      );
      assert.equal(badNews.status, 400);

      const badProduct = await productsPost(
        makeCtx(
          new Request('https://halaba-fc.pages.dev/api/products', {
            method: 'POST',
            headers: adminHeaders,
            body: JSON.stringify({
              id: 'shop-xss',
              name: { en: 'Home Jersey' },
              price: 1500,
              imageUrl: 'javascript:alert(document.domain)',
            }),
          }),
          db
        )
      );
      assert.equal(badProduct.status, 400);

      const badMatch = await matchesPost(
        makeCtx(
          new Request('https://halaba-fc.pages.dev/api/matches', {
            method: 'POST',
            headers: adminHeaders,
            body: JSON.stringify({
              id: 'm-xss',
              date: '2026-11-01',
              homeTeam: {
                id: 'halaba',
                name: 'HALABA City FC',
                isHalaba: true,
                logo: 'javascript:alert(1)',
                evilField: 'should-not-persist',
              },
              awayTeam: {
                id: 'fasil',
                name: 'Fasil Kenema',
                isHalaba: false,
              },
            }),
          }),
          db
        )
      );
      assert.equal(badMatch.status, 400);

      const badStanding = await standingsPut(
        makeCtx(
          new Request('https://halaba-fc.pages.dev/api/standings', {
            method: 'PUT',
            headers: adminHeaders,
            body: JSON.stringify({
              standings: [
                {
                  teamId: 'halaba',
                  teamName: 'HALABA City FC',
                  position: 1,
                  played: 1,
                  won: 1,
                  drawn: 0,
                  lost: 0,
                  goalsFor: 2,
                  goalsAgainst: 0,
                  points: 3,
                  badgeUrl: 'data:text/html,xss',
                },
              ],
            }),
          }),
          db
        )
      );
      assert.equal(badStanding.status, 400);

      assert.equal((db.sqlite.prepare('SELECT COUNT(*) AS c FROM players').get() as any).c, 0);
      assert.equal((db.sqlite.prepare('SELECT COUNT(*) AS c FROM news_articles').get() as any).c, 0);
      assert.equal((db.sqlite.prepare('SELECT COUNT(*) AS c FROM matches').get() as any).c, 0);
    });

    await test('Read mappers strip legacy unsafe image schemes and sanitizeMatchTeamPayload drops polluted fields', async () => {
      assert.equal(
        mapPlayerRow({
          id: 'p1',
          number: 9,
          name: 'Striker',
          position: 'Forward',
          nationality: 'Ethiopian',
          birth_year: 2001,
          appearances: 5,
          goals: 3,
          is_captain: 0,
          image: 'javascript:alert(1)',
          assists: 1,
          clean_sheets: 0,
          photo_url: 'data:text/html,bad',
          created_at: null,
          updated_at: null,
        }).photoUrl,
        undefined
      );

      assert.equal(
        mapStaffRow({
          id: 's1',
          name: 'Coach',
          role: 'Head Coach',
          department: 'FIRST_TEAM',
          nationality: 'Ethiopian',
          photo_url: 'data:image/svg+xml,<svg/>',
          created_at: null,
          updated_at: null,
        }).photoUrl,
        undefined
      );

      assert.equal(
        mapSponsorRow({
          id: 'sp1',
          name: 'Partner',
          image_url: 'javascript:alert(1)',
          website_url: 'https://halabacitysc.com',
        } as any).imageUrl,
        ''
      );

      assert.equal(
        mapNewsRow({
          id: 'n1',
          title_json: JSON.stringify({ en: 'Title' }),
          summary_json: JSON.stringify({ en: 'Sum' }),
          content_json: JSON.stringify({ en: 'Body' }),
          image_url: 'javascript:evil()',
        } as any).imageUrl,
        ''
      );

      assert.equal(
        mapProductRow({
          id: 'pr1',
          name_json: JSON.stringify({ en: 'Jersey' }),
          image_url: 'data:text/html,oops',
          price: 1200,
        }).imageUrl,
        ''
      );

      const db = new HardeningSqliteD1Database();
      const goodMatchRes = await matchesPost(
        makeCtx(
          new Request('https://halaba-fc.pages.dev/api/matches', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${adminToken}`,
            },
            body: JSON.stringify({
              id: 'm-clean',
              date: '2026-11-05',
              homeTeam: {
                id: 'halaba',
                name: 'HALABA City FC',
                isHalaba: true,
                logo: 'https://halabacitysc.com/images/halaba-crest-260.webp',
                __proto_pollute__: 'injected',
              },
              awayTeam: {
                id: 'bunna',
                name: 'Ethiopian Coffee',
                isHalaba: false,
              },
            }),
          }),
          db
        )
      );
      assert.equal(goodMatchRes.status, 201);
      const savedMatchRow = db.sqlite.prepare('SELECT * FROM matches WHERE id = ?').get('m-clean') as any;
      const parsedHome = JSON.parse(savedMatchRow.home_team_json);
      assert.equal(parsedHome.__proto_pollute__, undefined);
      assert.equal(
        mapMatchRow(savedMatchRow).homeTeam.logo,
        'https://halabacitysc.com/images/halaba-crest-260.webp'
      );
    });

    await test('Products endpoint masks unexpected D1 internal errors with generic HTTP 500', async () => {
      const db = new HardeningSqliteD1Database();
      // Drop required column or force internal failure after schema detection by throwing in D1
      const brokenDb: D1Database = {
        prepare(sql: string) {
          const inner = db.prepare(sql);
          if (sql.includes('INSERT INTO')) {
            const failStmt = {
              bind: () => failStmt,
              first: async () => null,
              run: async () => {
                throw new Error('D1_INTERNAL_SQL_SYNTAX_LEAK: column xyz near sqlite_master');
              },
              all: async () => ({ success: true, results: [] }),
            };
            return failStmt as unknown as D1PreparedStatement;
          }
          return inner;
        },
      };

      const res = await productsPost(
        makeCtx(
          new Request('https://halaba-fc.pages.dev/api/products', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${adminToken}`,
            },
            body: JSON.stringify({
              id: 'shop-err',
              name: { en: 'Training Kit' },
              price: 950,
            }),
          }),
          brokenDb
        )
      );
      assert.equal(res.status, 500);
      const body = (await res.json()) as any;
      assert.equal(body.error, 'An internal server error occurred. Please try again later.');
      assert.equal(String(body.error).includes('sqlite_master'), false);
      assert.equal(String(body.error).includes('D1_INTERNAL'), false);
    });

    await test('enforceApiRateLimit throttles excessive bursts with 429 and Retry-After', async () => {
      clearRateLimitBuckets();
      const makeReq = () =>
        new Request('https://halaba-fc.pages.dev/api/players', {
          headers: { 'CF-Connecting-IP': '198.51.100.42' },
        });

      for (let i = 0; i < 60; i++) {
        const blocked = enforceApiRateLimit(makeReq(), 'players-write', 60, 60_000, {});
        assert.equal(blocked, null);
      }

      const throttled = enforceApiRateLimit(makeReq(), 'players-write', 60, 60_000, {});
      assert.ok(throttled instanceof Response);
      assert.equal(throttled.status, 429);
      assert.ok(Number(throttled.headers.get('Retry-After')) >= 1);
    });

    await test('File magic-byte inspector and client URL guards block disguised SVG/HTML and unsafe schemes', async () => {
      // Valid raster signatures
      assert.equal(
        detectImageMagicType(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d])),
        'png'
      );
      assert.equal(
        detectImageMagicType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1])),
        'jpeg'
      );
      assert.equal(
        detectImageMagicType(new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 1, 0, 1, 0, 0, 0])),
        'gif'
      );
      assert.equal(
        detectImageMagicType(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x24, 0, 0, 0, 0x57, 0x45, 0x42, 0x50])),
        'webp'
      );

      // Disguised SVG / HTML / PE executable must be rejected
      const svgBytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
      const htmlBytes = new TextEncoder().encode('<!DOCTYPE html><html><script>alert(1)</script></html>');
      const exeBytes = new Uint8Array([0x4d, 0x5a, 0x90, 0, 3, 0, 0, 0, 4, 0, 0, 0]);
      assert.equal(detectImageMagicType(svgBytes), null);
      assert.equal(detectImageMagicType(htmlBytes), null);
      assert.equal(detectImageMagicType(exeBytes), null);

      // URL sanitizers
      assert.equal(getSafeImageUrl('javascript:alert(1)'), null);
      assert.equal(getSafeImageUrl('data:image/svg+xml;base64,PHN2Zz4='), null);
      assert.equal(getSafeImageUrl('data:text/html,<script>'), null);
      assert.equal(getSafeImageUrl('//evil.example/a.png'), null);
      assert.equal(getSafeImageUrl('/assets/images/crest.webp'), '/assets/images/crest.webp');
      assert.equal(getSafeImageUrl('https://halabacitysc.com/logo.png'), 'https://halabacitysc.com/logo.png');
      assert.equal(
        getSafeExternalUrl('javascript:window.location="https://evil.example"'),
        null
      );
      assert.equal(getSafeExternalUrl('https://halabacitysc.com'), 'https://halabacitysc.com/');
      assert.equal(getSafeCheckoutRedirectUrl('https://evil.example/phish'), null);
      assert.equal(
        getSafeCheckoutRedirectUrl('https://checkout.chapa.co/checkout/payment/abc'),
        'https://checkout.chapa.co/checkout/payment/abc'
      );
    });

    await test('Cloudflare Pages _headers defines hardened security headers & compatible CSP', async () => {
      const headersPath = path.resolve('public/_headers');
      const headersContent = fs.readFileSync(headersPath, 'utf8');
      assert.ok(headersContent.includes('X-Content-Type-Options: nosniff'));
      assert.ok(headersContent.includes('Referrer-Policy: strict-origin-when-cross-origin'));
      assert.ok(headersContent.includes('X-Frame-Options: SAMEORIGIN'));
      assert.ok(headersContent.includes('Strict-Transport-Security: max-age=31536000; includeSubDomains; preload'));
      assert.ok(headersContent.includes('Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(self)'));
      assert.ok(headersContent.includes('Content-Security-Policy:'));
      assert.ok(headersContent.includes("object-src 'none'"));
      assert.ok(headersContent.includes('https://checkout.chapa.co'));
      assert.ok(headersContent.includes('https://*.run.app'));
    });

    console.log('\n-----------------------------------------------------------------');
    console.log(`HARDENING VERIFICATION SUMMARY: ${passed} / ${total} checks PASSED.`);
    console.log('-----------------------------------------------------------------\n');
  } finally {
    globalThis.fetch = originalFetch;
    clearRateLimitBuckets();
  }
}

runTests().catch((err) => {
  console.error('\x1b[31m[HARDENING TEST FAILURE]\x1b[0m', err);
  process.exit(1);
});
