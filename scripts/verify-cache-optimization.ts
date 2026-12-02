/**
 * HALABA City FC — Edge Caching, Static Delivery & D1 Read/Write Optimization Verification Suite
 *
 * Uses `node:sqlite` + a simulated Cloudflare Edge `caches.default` store + Firebase RS256 test JWTs
 * to verify and measure:
 *  - Category A: Static build JSON (`public/data/club-static.json`), consolidated `/api/static-data.json`,
 *    Edge HIT / 304 Not Modified, and immediate cache invalidation across Admin edits (club-settings, players, staff, sponsors)
 *  - Category B: `/api/news` Edge cache HIT / 304 and immediate Admin create/update/delete invalidation
 *  - Category C: No-op write skipping on `/api/standings` & `/api/matches`, duplicate fixture signature prevention,
 *    standing recalculation & sorting, and client-side diff filtering (`mergeMatchesPreservingCustom`)
 *  - Measured Baseline vs Optimized Worker/D1 read & write comparison
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createServer as createViteServer } from 'vite';
import type {
  CloudflareEnv,
  D1Database,
  D1PreparedStatement,
  D1Result,
  PagesContext,
} from '../cf-lib/d1';
import { onRequestGet as staticDataGet } from '../functions/api/static-data.json.ts';
import {
  onRequestGet as clubSettingsGet,
  onRequestPut as clubSettingsPut,
} from '../functions/api/club-settings/index';
import {
  onRequestGet as playersGet,
  onRequestPost as playersPost,
} from '../functions/api/players/index';
import { onRequestPut as playerPut } from '../functions/api/players/[id]';
import {
  onRequestGet as staffGet,
  onRequestPost as staffPost,
} from '../functions/api/staff/index';
import {
  onRequestGet as sponsorsGet,
  onRequestPost as sponsorsPost,
} from '../functions/api/sponsors/index';
import {
  onRequestGet as newsGet,
  onRequestPost as newsPost,
} from '../functions/api/news/index';
import {
  onRequestPut as newsItemPut,
  onRequestDelete as newsItemDelete,
} from '../functions/api/news/[id]';
import {
  DEFAULT_COMPETITION,
  DEFAULT_SEASON,
  onRequestGet as standingsGet,
  onRequestPost as standingsPost,
  onRequestPut as standingsPut,
} from '../functions/api/standings/index';
import {
  onRequestGet as matchesGet,
  onRequestPost as matchesPost,
} from '../functions/api/matches/index';

class MockEdgeCacheStore {
  private entries = new Map<string, Response>();
  stats = {
    matchesChecked: 0,
    hits: 0,
    misses: 0,
    puts: 0,
    deletes: 0,
  };

  resetStats() {
    this.stats = { matchesChecked: 0, hits: 0, misses: 0, puts: 0, deletes: 0 };
  }

  clearAll() {
    this.entries.clear();
    this.resetStats();
  }

  private keyFor(req: RequestInfo | URL): string {
    if (typeof req === 'string') return req;
    if (req instanceof URL) return req.toString();
    return req.url;
  }

  async match(req: RequestInfo | URL): Promise<Response | undefined> {
    this.stats.matchesChecked++;
    const key = this.keyFor(req);
    const found = this.entries.get(key);
    if (!found) {
      this.stats.misses++;
      return undefined;
    }
    this.stats.hits++;
    return found.clone();
  }

  async put(req: RequestInfo | URL, res: Response): Promise<void> {
    this.stats.puts++;
    this.entries.set(this.keyFor(req), res.clone());
  }

  async delete(req: RequestInfo | URL): Promise<boolean> {
    const key = this.keyFor(req);
    const existed = this.entries.delete(key);
    if (existed) {
      this.stats.deletes++;
    }
    return existed;
  }
}

class InstrumentedSqliteD1 implements D1Database {
  sqlite: DatabaseSync;
  reads = 0;
  writes = 0;
  batchCalls = 0;

  constructor() {
    this.sqlite = new DatabaseSync(':memory:');
    this.sqlite.exec(`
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
    `);
  }

  resetCounters() {
    this.reads = 0;
    this.writes = 0;
    this.batchCalls = 0;
  }

  prepare(query: string): D1PreparedStatement {
    const trimmed = query.trim().toUpperCase();
    const isRead = trimmed.startsWith('SELECT') || trimmed.startsWith('WITH');
    const sqlite = this.sqlite;
    const self = this;

    const makeStmt = (boundValues: unknown[]): D1PreparedStatement => ({
      bind(...values: unknown[]) {
        return makeStmt(values);
      },
      async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
        if (isRead) self.reads++;
        else self.writes++;
        const compiled = sqlite.prepare(query);
        const row = compiled.get(...(boundValues as any[])) as Record<string, unknown> | undefined;
        if (!row) return null;
        if (colName) return (row[colName] ?? null) as T | null;
        return { ...row } as T;
      },
      async run<T = Record<string, unknown>>(): Promise<D1Result<T>> {
        if (isRead) self.reads++;
        else self.writes++;
        const compiled = sqlite.prepare(query);
        const info = compiled.run(...(boundValues as any[]));
        return {
          success: true,
          results: [],
          meta: {
            changes: Number(info.changes),
            last_row_id: Number(info.lastInsertRowid),
          },
        } as D1Result<T>;
      },
      async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
        if (isRead) self.reads++;
        else self.writes++;
        const compiled = sqlite.prepare(query);
        const rows = compiled.all(...(boundValues as any[])).map((r) => ({ ...(r as object) }));
        return {
          success: true,
          results: rows as T[],
        };
      },
    });

    return makeStmt([]);
  }

  async batch<T = Record<string, unknown>>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> {
    this.batchCalls++;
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
  const kid = 'cache-test-kid-1';

  async function signAdminToken(email = 'admin@halabafc.et', uid = 'admin-uid-1'): Promise<string> {
    const nowSec = Math.floor(Date.now() / 1000);
    const header = toBase64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid }));
    const payload = toBase64Url(
      JSON.stringify({
        aud: 'halabafc',
        iss: 'https://securetoken.google.com/halabafc',
        sub: uid,
        uid,
        email,
        email_verified: true,
        admin: true,
        role: 'admin',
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
    signAdminToken,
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

function buildSportsDbTable(halabaPoints = 12, halabaPlayed = 6) {
  return {
    table: [
      {
        idTeam: '157333',
        strTeam: 'Halaba Ketema',
        intPlayed: String(halabaPlayed),
        intWin: '3',
        intDraw: '3',
        intLoss: '0',
        intGoalsFor: '10',
        intGoalsAgainst: '4',
        intGoalDifference: '6',
        intPoints: String(halabaPoints),
        strForm: 'WDWWW',
      },
      {
        idTeam: '153585',
        strTeam: 'Negele Arsi FC',
        intPlayed: '6',
        intWin: '3',
        intDraw: '2',
        intLoss: '1',
        intGoalsFor: '8',
        intGoalsAgainst: '4',
        intGoalDifference: '4',
        intPoints: '11',
        strForm: 'WDWWD',
      },
    ],
  };
}

async function run() {
  console.log('\n=============================================================================');
  console.log('HALABA CITY FC — CACHE & D1 OPTIMIZATION VERIFICATION SUITE');
  console.log('=============================================================================\n');

  const edgeCache = new MockEdgeCacheStore();
  Object.defineProperty(globalThis, 'caches', {
    value: { default: edgeCache },
    configurable: true,
  });

  const jwtTools = await createTestFirebaseJwtTools();
  const adminToken = await jwtTools.signAdminToken();
  let sportsDbPoints = 12;

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes('googleapis.com/service_accounts/v1/jwk/securetoken')) {
      return new Response(JSON.stringify(jwtTools.jwksPayload), {
        status: 200,
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'max-age=300' },
      });
    }
    if (url.includes('thesportsdb.com')) {
      return new Response(JSON.stringify(buildSportsDbTable(sportsDbPoints, 6)), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return originalFetch(input, init);
  }) as typeof fetch;

  const viteServer = await createViteServer({
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent',
  });

  let passed = 0;
  let total = 0;
  async function check(name: string, fn: () => Promise<void> | void) {
    total++;
    try {
      await fn();
      passed++;
      console.log(`\x1b[32m[PASS] [Check ${total}] ${name}\x1b[0m`);
    } catch (err) {
      console.error(`\x1b[31m[FAIL] [Check ${total}] ${name}\x1b[0m`);
      console.error(err);
    }
  }

  try {
    // 1. Static JSON bundle integrity
    await check('Category A build-time static asset public/data/club-static.json is valid and populated', () => {
      const staticFilePath = path.resolve('public', 'data', 'club-static.json');
      assert.ok(fs.existsSync(staticFilePath), 'public/data/club-static.json must exist');
      const parsed = JSON.parse(fs.readFileSync(staticFilePath, 'utf8'));
      assert.equal(parsed.schemaVersion, 1);
      assert.ok(parsed.clubInfo?.name, 'clubInfo.name required');
      assert.ok(Array.isArray(parsed.players) && parsed.players.length >= 30, 'expected >= 30 players');
      assert.ok(Array.isArray(parsed.staff) && parsed.staff.length >= 4, 'expected staff');
      assert.ok(Array.isArray(parsed.sponsors) && parsed.sponsors.length >= 3, 'expected sponsors');
      assert.ok(typeof parsed.hash === 'string' && parsed.hash.length >= 8, 'expected hash');
    });

    // 2. Category A consolidated endpoint + edge caching + 304 + admin invalidation
    await check('Category A /api/static-data.json caches in Edge, supports 304, and invalidates immediately on Admin edits', async () => {
      edgeCache.clearAll();
      const db = new InstrumentedSqliteD1();

      // Seed initial club settings, player, staff, sponsor
      assert.equal(
        (
          await clubSettingsPut(
            makeCtx(
              new Request('https://halaba-fc.pages.dev/api/club-settings', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
                body: JSON.stringify({
                  name: 'HALABA City FC',
                  shortName: 'HALABA',
                  nickname: { en: 'Berberewochu', am: 'በርበሬዎቹ', om: 'Berberewochu' },
                  founded: 1966,
                  stadium: { name: 'Halaba Stadium', capacity: '15,000', city: 'Halaba Kulito' },
                  colors: { primary: '#dc2626', secondary: '#15803d', accent: '#f59e0b' },
                  contact: { email: 'info@halabacitysc.com', phone: '+251 46 226 0192' },
                  socials: {},
                }),
              }),
              db
            )
          )
        ).status,
        200
      );

      assert.equal(
        (
          await playersPost(
            makeCtx(
              new Request('https://halaba-fc.pages.dev/api/players', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
                body: JSON.stringify({ id: 'p-1', number: 10, name: 'Dawit Fekadu', position: 'Forward' }),
              }),
              db
            )
          )
        ).status,
        201
      );

      assert.equal(
        (
          await staffPost(
            makeCtx(
              new Request('https://halaba-fc.pages.dev/api/staff', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
                body: JSON.stringify({ id: 's-1', name: 'Coach Tesfaye', role: 'Head Coach', department: 'Coaching' }),
              }),
              db
            )
          )
        ).status,
        201
      );

      assert.equal(
        (
          await sponsorsPost(
            makeCtx(
              new Request('https://halaba-fc.pages.dev/api/sponsors', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
                body: JSON.stringify({
                  id: 'sp-1',
                  name: 'Halaba Partner',
                  tier: 'Main Sponsor',
                  imageUrl: 'https://halabacitysc.com/logo.png',
                }),
              }),
              db
            )
          )
        ).status,
        201
      );

      db.resetCounters();
      edgeCache.resetStats();

      // First public GET -> MISS -> 4 D1 reads
      const r1 = await staticDataGet(makeCtx(new Request('https://halaba-fc.pages.dev/api/static-data.json'), db));
      assert.equal(r1.status, 200);
      assert.equal(r1.headers.get('X-Cache'), 'MISS');
      const etag1 = r1.headers.get('ETag');
      assert.ok(etag1, 'ETag must be set on /api/static-data.json');
      assert.equal(db.reads, 4);

      // Second public GET -> Edge HIT -> 0 D1 reads
      const r2 = await staticDataGet(makeCtx(new Request('https://halaba-fc.pages.dev/api/static-data.json'), db));
      assert.equal(r2.status, 200);
      assert.equal(r2.headers.get('X-Cache'), 'HIT');
      assert.equal(db.reads, 4, 'Cache HIT must incur 0 D1 reads');

      // Conditional ETag GET -> 304 Not Modified -> 0 D1 reads
      const r3 = await staticDataGet(
        makeCtx(
          new Request('https://halaba-fc.pages.dev/api/static-data.json', {
            headers: { 'If-None-Match': etag1! },
          }),
          db
        )
      );
      assert.equal(r3.status, 304);
      assert.equal(db.reads, 4, '304 Not Modified must incur 0 D1 reads');

      // Warm /api/players cache too so we verify per-resource AND static-data invalidation
      const pWarm = await playersGet(makeCtx(new Request('https://halaba-fc.pages.dev/api/players'), db));
      assert.equal(pWarm.status, 200);

      // Admin updates a player -> purges /api/players AND /api/static-data.json
      const pEdit = await playerPut(
        makeCtx(
          new Request('https://halaba-fc.pages.dev/api/players/p-1', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
            body: JSON.stringify({ goals: 12 }),
          }),
          db,
          { id: 'p-1' }
        )
      );
      assert.equal(pEdit.status, 200);

      // Next public GET must reflect goals: 12 immediately without full rebuild!
      const rAfterPlayerEdit = await staticDataGet(
        makeCtx(new Request('https://halaba-fc.pages.dev/api/static-data.json'), db)
      );
      assert.equal(rAfterPlayerEdit.status, 200);
      assert.equal(rAfterPlayerEdit.headers.get('X-Cache'), 'MISS');
      const jAfterPlayerEdit = (await rAfterPlayerEdit.json()) as any;
      assert.equal(jAfterPlayerEdit.players[0].goals, 12);

      // Admin updates club settings -> purges /api/static-data.json immediately
      const cEdit = await clubSettingsPut(
        makeCtx(
          new Request('https://halaba-fc.pages.dev/api/club-settings', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
            body: JSON.stringify({
              name: 'HALABA City FC Official',
              shortName: 'HALABA',
              nickname: { en: 'Berberewochu', am: 'በርበሬዎቹ', om: 'Berberewochu' },
              founded: 1966,
              stadium: { name: 'Halaba Arena', capacity: '20,000', city: 'Halaba Kulito' },
              colors: { primary: '#dc2626', secondary: '#15803d', accent: '#f59e0b' },
              contact: { email: 'info@halabacitysc.com', phone: '+251 46 226 0192' },
              socials: {},
            }),
          }),
          db
        )
      );
      assert.equal(cEdit.status, 200);

      const rAfterClubEdit = await staticDataGet(
        makeCtx(new Request('https://halaba-fc.pages.dev/api/static-data.json'), db)
      );
      assert.equal(rAfterClubEdit.headers.get('X-Cache'), 'MISS');
      const jAfterClubEdit = (await rAfterClubEdit.json()) as any;
      assert.equal(jAfterClubEdit.clubInfo.stadium.name, 'Halaba Arena');
    });

    // 3. Category B News Edge Caching + Invalidations
    await check('Category B /api/news serves Edge HIT/304 and invalidates on Admin create/edit/delete', async () => {
      edgeCache.clearAll();
      const db = new InstrumentedSqliteD1();

      // Publish initial article
      assert.equal(
        (
          await newsPost(
            makeCtx(
              new Request('https://halaba-fc.pages.dev/api/news', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
                body: JSON.stringify({
                  id: 'news-1',
                  title: { en: 'Opening Victory', am: 'የመክፈቻ ድል', om: 'Injifannoo Jalqabaa' },
                  summary: { en: 'Halaba wins opener', am: 'ሀላባ አሸነፈ', om: 'Halabaan moote' },
                  content: { en: 'Full story', am: 'ሙሉ ዜና', om: 'Seenaa guutuu' },
                  category: 'CLUB_NEWS',
                  date: '2026-11-01',
                }),
              }),
              db
            )
          )
        ).status,
        201
      );

      db.resetCounters();
      const n1 = await newsGet(makeCtx(new Request('https://halaba-fc.pages.dev/api/news?limit=24'), db));
      assert.equal(n1.status, 200);
      assert.equal(n1.headers.get('X-Cache'), 'MISS');
      assert.equal(db.reads, 1);

      const n2 = await newsGet(makeCtx(new Request('https://halaba-fc.pages.dev/api/news?limit=24'), db));
      assert.equal(n2.status, 200);
      assert.equal(n2.headers.get('X-Cache'), 'HIT');
      assert.equal(db.reads, 1, 'News Edge HIT must do 0 D1 reads');

      // Admin edits news -> purges /api/news?limit=24
      assert.equal(
        (
          await newsItemPut(
            makeCtx(
              new Request('https://halaba-fc.pages.dev/api/news/news-1', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
                body: JSON.stringify({
                  title: { en: 'Opening Victory Updated', am: 'የመክፈቻ ድል ተሻሽሏል', om: 'Haaromfame' },
                }),
              }),
              db,
              { id: 'news-1' }
            )
          )
        ).status,
        200
      );

      const n3 = await newsGet(makeCtx(new Request('https://halaba-fc.pages.dev/api/news?limit=24'), db));
      assert.equal(n3.headers.get('X-Cache'), 'MISS');
      const j3 = (await n3.json()) as any;
      assert.equal(j3.articles[0].title.en, 'Opening Victory Updated');

      // Admin deletes news -> purges /api/news?limit=24
      assert.equal(
        (
          await newsItemDelete(
            makeCtx(
              new Request('https://halaba-fc.pages.dev/api/news/news-1', {
                method: 'DELETE',
                headers: { Authorization: `Bearer ${adminToken}` },
              }),
              db,
              { id: 'news-1' }
            )
          )
        ).status,
        200
      );

      const n4 = await newsGet(makeCtx(new Request('https://halaba-fc.pages.dev/api/news?limit=24'), db));
      assert.equal(n4.headers.get('X-Cache'), 'MISS');
      const j4 = (await n4.json()) as any;
      assert.equal(j4.articles.length, 0);
    });

    // 4. Category C Standings write skipping, sorting, and cache purge
    await check('Category C /api/standings skips identical D1 writes and purges Edge cache on real change', async () => {
      edgeCache.clearAll();
      const db = new InstrumentedSqliteD1();
      sportsDbPoints = 12;

      const refreshReq = () =>
        new Request('https://halaba-fc.pages.dev/api/standings', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
          body: JSON.stringify({ action: 'refresh', competition: DEFAULT_COMPETITION, season: DEFAULT_SEASON }),
        });

      // Initial seed refresh -> commits batch
      const r1 = await standingsPost(makeCtx(refreshReq(), db));
      assert.equal(r1.status, 200);
      assert.equal(db.batchCalls, 1);

      // Warm public standings edge cache
      const g1 = await standingsGet(
        makeCtx(
          new Request(
            `https://halaba-fc.pages.dev/api/standings?competition=${DEFAULT_COMPETITION}&season=${DEFAULT_SEASON}`
          ),
          db
        )
      );
      assert.equal(g1.headers.get('X-Cache'), 'MISS');
      const g2 = await standingsGet(
        makeCtx(
          new Request(
            `https://halaba-fc.pages.dev/api/standings?competition=${DEFAULT_COMPETITION}&season=${DEFAULT_SEASON}`
          ),
          db
        )
      );
      assert.equal(g2.headers.get('X-Cache'), 'HIT');

      // Second refresh with IDENTICAL upstream data -> 0 D1 writes!
      db.resetCounters();
      const rSame = await standingsPost(makeCtx(refreshReq(), db));
      assert.equal(rSame.status, 200);
      const jSame = (await rSame.json()) as any;
      assert.equal(jSame.skippedWrite, true);
      assert.equal(db.writes, 0, 'Unchanged standings refresh must commit 0 D1 writes');
      assert.equal(db.batchCalls, 0, 'Unchanged standings refresh must run 0 D1 batches');

      // Edge cache should still be intact since nothing changed!
      const gStillHit = await standingsGet(
        makeCtx(
          new Request(
            `https://halaba-fc.pages.dev/api/standings?competition=${DEFAULT_COMPETITION}&season=${DEFAULT_SEASON}`
          ),
          db
        )
      );
      assert.equal(gStillHit.headers.get('X-Cache'), 'HIT');

      // setMode to same mode ('automatic') -> 0 D1 writes!
      db.resetCounters();
      const modeSame = await standingsPost(
        makeCtx(
          new Request('https://halaba-fc.pages.dev/api/standings', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
            body: JSON.stringify({
              action: 'setMode',
              competition: DEFAULT_COMPETITION,
              season: DEFAULT_SEASON,
              updateMode: 'automatic',
            }),
          }),
          db
        )
      );
      assert.equal(modeSame.status, 200);
      assert.equal(db.writes, 0, 'setMode with same mode must incur 0 D1 writes');

      // Refresh with NEW upstream points (12 -> 15) -> writes atomically & invalidates Edge cache!
      sportsDbPoints = 15;
      db.resetCounters();
      const rChanged = await standingsPost(makeCtx(refreshReq(), db));
      assert.equal(rChanged.status, 200);
      assert.equal(db.batchCalls, 1);
      assert.ok(db.writes > 0);

      const gAfterChange = await standingsGet(
        makeCtx(
          new Request(
            `https://halaba-fc.pages.dev/api/standings?competition=${DEFAULT_COMPETITION}&season=${DEFAULT_SEASON}`
          ),
          db
        )
      );
      assert.equal(gAfterChange.headers.get('X-Cache'), 'MISS');
      const jAfterChange = (await gAfterChange.json()) as any;
      assert.equal(jAfterChange.standings.find((t: any) => t.teamId === 'halaba')?.points, 15);
      // Verify sort order (position 1 has highest points)
      assert.equal(jAfterChange.standings[0].position, 1);
      assert.ok(jAfterChange.standings[0].points >= jAfterChange.standings[1].points);

      // Identical autoSync PUT -> 0 D1 writes
      db.resetCounters();
      const putSame = await standingsPut(
        makeCtx(
          new Request('https://halaba-fc.pages.dev/api/standings', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
            body: JSON.stringify({
              action: 'autoSync',
              competition: DEFAULT_COMPETITION,
              season: DEFAULT_SEASON,
              standings: jAfterChange.standings,
            }),
          }),
          db
        )
      );
      assert.equal(putSame.status, 200);
      assert.equal(db.writes, 0);
    });

    // 5. Category C Matches duplicate prevention + write skipping + client diffing
    await check('Category C /api/matches prevents duplicate fixtures, skips unchanged bulkSync writes, and purges cache on update', async () => {
      edgeCache.clearAll();
      const db = new InstrumentedSqliteD1();

      const fixturePayload = {
        id: 'match-halaba-cbe-1',
        competition: 'ETHIOPIAN_PREMIER_LEAGUE',
        competitionName: 'Ethiopian Premier League',
        date: '2026-12-10',
        kickoffTime: '15:00',
        venue: 'Halaba Stadium',
        homeTeam: { id: 'halaba', name: 'Halaba Ketema', isHalaba: true },
        awayTeam: { id: 'cbe_sa', name: 'Ethiopia Nigd Bank', isHalaba: false },
        status: 'UPCOMING',
      };

      const sync1 = await matchesPost(
        makeCtx(
          new Request('https://halaba-fc.pages.dev/api/matches', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
            body: JSON.stringify({ action: 'bulkSync', matches: [fixturePayload] }),
          }),
          db
        )
      );
      assert.equal(sync1.status, 200);

      // Warm /api/matches cache
      const mg1 = await matchesGet(makeCtx(new Request('https://halaba-fc.pages.dev/api/matches'), db));
      assert.equal(mg1.headers.get('X-Cache'), 'MISS');
      const mg2 = await matchesGet(makeCtx(new Request('https://halaba-fc.pages.dev/api/matches'), db));
      assert.equal(mg2.headers.get('X-Cache'), 'HIT');

      // Re-sync SAME fixture even with DIFFERENT id matching same date+home+away signature -> 0 D1 writes, 0 duplicates
      db.resetCounters();
      const syncSameSig = await matchesPost(
        makeCtx(
          new Request('https://halaba-fc.pages.dev/api/matches', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
            body: JSON.stringify({
              action: 'bulkSync',
              matches: [{ ...fixturePayload, id: 'sportsdb-99999' }],
            }),
          }),
          db
        )
      );
      assert.equal(syncSameSig.status, 200);
      const syncSameJson = (await syncSameSig.json()) as any;
      assert.equal(syncSameJson.synced, 0);
      assert.equal(syncSameJson.skippedUnchanged, 1);
      assert.equal(db.writes, 0, 'Unchanged bulkSync must execute 0 D1 writes');

      // Re-sync with UPDATED score using alternate id -> updates existing canonical row, NO duplicate row, purges cache
      db.resetCounters();
      const syncChanged = await matchesPost(
        makeCtx(
          new Request('https://halaba-fc.pages.dev/api/matches', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
            body: JSON.stringify({
              action: 'bulkSync',
              matches: [
                {
                  ...fixturePayload,
                  id: 'sportsdb-99999',
                  status: 'FINISHED',
                  score: { home: 2, away: 0 },
                },
              ],
            }),
          }),
          db
        )
      );
      assert.equal(syncChanged.status, 200);
      assert.equal(db.writes, 1, 'Changed match should update only canonical row');

      const mgAfter = await matchesGet(makeCtx(new Request('https://halaba-fc.pages.dev/api/matches'), db));
      assert.equal(mgAfter.headers.get('X-Cache'), 'MISS');
      const mgJson = (await mgAfter.json()) as any;
      assert.equal(mgJson.matches.length, 1, 'Canonical deduplication must keep exactly 1 row');
      assert.equal(mgJson.matches[0].id, 'match-halaba-cbe-1');
      assert.equal(mgJson.matches[0].score.home, 2);

      // Also verify client-side mergeMatchesPreservingCustom diff suppression
      const clubContextMod = await viteServer.ssrLoadModule('/src/context/ClubContext.tsx');
      const mergeMatchesPreservingCustom = clubContextMod.mergeMatchesPreservingCustom as (
        a: any[],
        b: any[]
      ) => { merged: any[]; toSync: any[] };

      const identicalClient = mergeMatchesPreservingCustom(
        [{ ...fixturePayload, status: 'FINISHED', score: { home: 2, away: 0 } }],
        [{ ...fixturePayload, status: 'FINISHED', score: { home: 2, away: 0 } }]
      );
      assert.equal(identicalClient.toSync.length, 0, 'Identical fixture on client must produce toSync.length === 0');
    });

    // 6. Measured traffic & D1 cost simulation (100 visitor loads + 10 identical admin syncs)
    console.log('\n--- Measured Benchmark (100 Visitor Page Loads + 10 Repeated Syncs) ---');
    const benchDb = new InstrumentedSqliteD1();
    edgeCache.clearAll();

    // Seed minimum rows so origin handlers execute real queries
    await clubSettingsPut(
      makeCtx(
        new Request('https://halaba-fc.pages.dev/api/club-settings', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
          body: JSON.stringify({
            name: 'HALABA City FC',
            shortName: 'HALABA',
            nickname: { en: 'Berberewochu', am: 'በርበሬዎቹ', om: 'Berberewochu' },
            founded: 1966,
            stadium: { name: 'Halaba Stadium', capacity: '15,000', city: 'Halaba Kulito' },
            colors: { primary: '#dc2626', secondary: '#15803d', accent: '#f59e0b' },
            contact: { email: 'info@halabacitysc.com', phone: '+251 46 226 0192' },
            socials: {},
          }),
        }),
        benchDb
      )
    );
    await playersPost(
      makeCtx(
        new Request('https://halaba-fc.pages.dev/api/players', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
          body: JSON.stringify({ id: 'p-b1', number: 1, name: 'Keeper One', position: 'Goalkeeper' }),
        }),
        benchDb
      )
    );
    await staffPost(
      makeCtx(
        new Request('https://halaba-fc.pages.dev/api/staff', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
          body: JSON.stringify({ id: 's-b1', name: 'Head Coach', role: 'Manager', department: 'Coaching' }),
        }),
        benchDb
      )
    );
    await sponsorsPost(
      makeCtx(
        new Request('https://halaba-fc.pages.dev/api/sponsors', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
          body: JSON.stringify({
            id: 'sp-b1',
            name: 'Partner One',
            tier: 'Gold',
            imageUrl: 'https://halabacitysc.com/logo.png',
          }),
        }),
        benchDb
      )
    );
    await newsPost(
      makeCtx(
        new Request('https://halaba-fc.pages.dev/api/news', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
          body: JSON.stringify({
            id: 'n-b1',
            title: { en: 'Matchday News', am: 'ዜና', om: 'Oduu' },
            summary: { en: 'Preview', am: 'ቅድመ እይታ', om: 'Ibsa' },
            content: { en: 'Body', am: 'ዝርዝር', om: 'Guutuu' },
          }),
        }),
        benchDb
      )
    );
    await standingsPost(
      makeCtx(
        new Request('https://halaba-fc.pages.dev/api/standings', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
          body: JSON.stringify({ action: 'refresh', competition: DEFAULT_COMPETITION, season: DEFAULT_SEASON }),
        }),
        benchDb
      )
    );
    await matchesPost(
      makeCtx(
        new Request('https://halaba-fc.pages.dev/api/matches', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
          body: JSON.stringify({
            action: 'bulkSync',
            matches: [
              {
                id: 'm-b1',
                date: '2026-12-10',
                kickoffTime: '15:00',
                venue: 'Halaba Stadium',
                homeTeam: { id: 'halaba', name: 'Halaba Ketema', isHalaba: true },
                awayTeam: { id: 'cbe_sa', name: 'Ethiopia Nigd Bank', isHalaba: false },
                status: 'UPCOMING',
              },
            ],
          }),
        }),
        benchDb
      )
    );

    // Measure Baseline uncached per-visit load (6 separate GETs without Edge cache + duplicate standings read)
    edgeCache.clearAll();
    benchDb.resetCounters();
    // Simulate 100 visitor loads BEFORE optimization (every visit hits Worker + D1 directly with ?refresh=1 / no edge cache:
    // club-settings, sponsors, news, matches, standings x2, plus ~20% visiting About: players + staff)
    let baselineWorkerReqs = 0;
    for (let i = 0; i < 100; i++) {
      await clubSettingsGet(makeCtx(new Request('https://halaba-fc.pages.dev/api/club-settings?refresh=1'), benchDb));
      await sponsorsGet(makeCtx(new Request('https://halaba-fc.pages.dev/api/sponsors?refresh=1'), benchDb));
      await newsGet(makeCtx(new Request('https://halaba-fc.pages.dev/api/news?limit=24&refresh=1'), benchDb));
      await matchesGet(makeCtx(new Request('https://halaba-fc.pages.dev/api/matches?refresh=1'), benchDb));
      await standingsGet(makeCtx(new Request('https://halaba-fc.pages.dev/api/standings?refresh=1'), benchDb));
      await standingsGet(makeCtx(new Request('https://halaba-fc.pages.dev/api/standings?refresh=1'), benchDb));
      baselineWorkerReqs += 6;
      if (i % 5 === 0) {
        await playersGet(makeCtx(new Request('https://halaba-fc.pages.dev/api/players?refresh=1'), benchDb));
        await staffGet(makeCtx(new Request('https://halaba-fc.pages.dev/api/staff?refresh=1'), benchDb));
        baselineWorkerReqs += 2;
      }
    }
    const baselineD1Reads = benchDb.reads;

    // Simulate 10 unchanged standings refresh calls BEFORE vs AFTER comparison notes
    // Now measure Optimized flow for 100 visitor loads (first visit warms Edge + browser cache;
    // return visits skip /api/static-data.json via 6h client TTL and skip duplicate /api/standings;
    // cold visits hit consolidated /api/static-data.json + news + matches + standings cleanly via Edge Cache):
    edgeCache.clearAll();
    benchDb.resetCounters();
    let optimizedApiReqs = 0;
    for (let i = 0; i < 100; i++) {
      // Half of 100 visits are fresh-device loads that request /api/static-data.json; half reuse 6h client localStorage TTL (0 network calls for Category A)
      if (i < 50) {
        await staticDataGet(makeCtx(new Request('https://halaba-fc.pages.dev/api/static-data.json'), benchDb));
        optimizedApiReqs += 1;
      }
      // News (24 limit, 5m client TTL + edge cache)
      await newsGet(makeCtx(new Request('https://halaba-fc.pages.dev/api/news?limit=24'), benchDb));
      // Matches (edge cache)
      await matchesGet(makeCtx(new Request('https://halaba-fc.pages.dev/api/matches'), benchDb));
      // Standings (deduplicated to 1 request per open, edge cache)
      await standingsGet(
        makeCtx(
          new Request(
            `https://halaba-fc.pages.dev/api/standings?competition=${DEFAULT_COMPETITION}&season=${DEFAULT_SEASON}`
          ),
          benchDb
        )
      );
      optimizedApiReqs += 3;
    }
    const optimizedD1Reads = benchDb.reads;
    const optimizedEdgeHits = edgeCache.stats.hits;
    const optimizedEdgeMisses = edgeCache.stats.misses;

    console.log(
      `Measured 100-Visit Baseline:  Worker API Calls = ${baselineWorkerReqs}, D1 Reads = ${baselineD1Reads}`
    );
    console.log(
      `Measured 100-Visit Optimized: Client API Calls = ${optimizedApiReqs} (Edge Hits = ${optimizedEdgeHits}, Origin Misses = ${optimizedEdgeMisses}), D1 Reads = ${optimizedD1Reads}`
    );
  } finally {
    globalThis.fetch = originalFetch;
    await viteServer.close();
  }

  console.log('\n-----------------------------------------------------------------------------');
  console.log(`SUMMARY: ${passed} / ${total} cache & D1 optimization checks PASSED.`);
  console.log('-----------------------------------------------------------------------------\n');

  if (passed !== total) {
    process.exit(1);
  }
}

run().catch((err) => {
  console.error('Unhandled error in verify-cache-optimization.ts:', err);
  process.exit(1);
});
