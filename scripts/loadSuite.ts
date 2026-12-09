import { spawn, ChildProcess } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import http from 'http';
import path from 'path';
import dotenv from '../backend/node_modules/dotenv';
import { Pool } from '../backend/node_modules/pg';
import sharp from '../backend/node_modules/sharp';
import argon2 from '../backend/node_modules/argon2';

const PROJECT_ROOT = path.resolve(__dirname, '..');
dotenv.config({ path: path.join(PROJECT_ROOT, '.env') });

const BASE_DB_URL = process.env.DATABASE_URL || 'postgresql://doomsday_app:dev@127.0.0.1:5432/operation_doomsday';
const UPLOAD_TMP = '/tmp/doomsday_load_uploads';
const LOAD_PORT = Number(process.env.LOAD_SERVER_PORT || 4100);
const BASE_URL = process.env.LOAD_TARGET_URL || `http://127.0.0.1:${LOAD_PORT}`;

const args = new Map<string, string>();
for (const raw of process.argv.slice(2)) {
  const [k, v] = raw.replace(/^--/, '').split('=');
  if (k) args.set(k, v ?? '1');
}

const MODE = args.get('mode') || 'matrix'; // baseline | 150 | 200 | 300 | spike | stress | endurance | matrix
const SINGLE_NAT = args.get('single-nat') === '1';
const DURATION_SEC = Number(args.get('duration') || 30);

interface ReqSample {
  op: string;
  status: number;
  ms: number;
  bytes: number;
  err?: string;
}

interface VUser {
  username: string;
  ip: string;
  cookie: string;
  csrf: string;
  teamId?: string;
}

const sharedAgent = new http.Agent({ keepAlive: true, maxSockets: 2048 });

function httpReq(opts: {
  method?: string;
  path: string;
  cookie?: string;
  csrf?: string;
  idempotencyKey?: string;
  ip?: string;
  body?: any;
  timeoutMs?: number;
}): Promise<{ status: number; ms: number; bytes: number; bodyText: string; setCookie: string | null; err?: string }> {
  return new Promise((resolve) => {
    const t0 = performance.now();
    const u = new URL(`${BASE_URL}${opts.path}`);
    const payload = opts.body !== undefined ? JSON.stringify(opts.body) : null;
    const headers: Record<string, string> = {};
    if (payload) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = String(Buffer.byteLength(payload));
    }
    if (opts.cookie) headers['Cookie'] = opts.cookie;
    if (opts.csrf) headers['X-CSRF-Token'] = opts.csrf;
    if (opts.idempotencyKey) headers['Idempotency-Key'] = opts.idempotencyKey;
    if (opts.ip) headers['X-Forwarded-For'] = opts.ip;

    const req = http.request(
      {
        hostname: u.hostname,
        port: u.port,
        path: u.pathname + u.search,
        method: opts.method || 'GET',
        headers,
        agent: sharedAgent,
        timeout: opts.timeoutMs ?? 15_000,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (d) => chunks.push(d));
        res.on('end', () => {
          const buf = Buffer.concat(chunks);
          const sc = res.headers['set-cookie'];
          let cookieVal: string | null = null;
          if (Array.isArray(sc)) {
            const match = sc.find((c) => c.startsWith('od_session='));
            if (match) cookieVal = match.split(';')[0];
          }
          resolve({
            status: res.statusCode ?? 0,
            ms: performance.now() - t0,
            bytes: buf.length,
            bodyText: buf.toString('utf8'),
            setCookie: cookieVal,
          });
        });
      }
    );
    req.on('timeout', () => {
      req.destroy(new Error('TIMEOUT'));
    });
    req.on('error', (err) => {
      resolve({ status: 0, ms: performance.now() - t0, bytes: 0, bodyText: '', setCookie: null, err: err.message });
    });
    if (payload) req.write(payload);
    req.end();
  });
}

function openSseClient(ip: string, cookie?: string): Promise<http.ClientRequest> {
  return new Promise((resolve) => {
    const u = new URL(`${BASE_URL}${cookie ? '/api/v1/sse/event' : '/api/v1/sse/display'}`);
    const headers: Record<string, string> = { 'X-Forwarded-For': ip };
    if (cookie) headers['Cookie'] = cookie;
    const req = http.request(
      { hostname: u.hostname, port: u.port, path: u.pathname, method: 'GET', headers },
      () => resolve(req)
    );
    req.on('error', () => resolve(req));
    req.end();
  });
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return Number(sorted[idx].toFixed(1));
}

function summarize(op: string, samples: ReqSample[], durationSec: number) {
  const filtered = op === 'ALL' ? samples : samples.filter((s) => s.op === op);
  const times = filtered.map((s) => s.ms).sort((a, b) => a - b);
  const errors = filtered.filter((s) => s.status === 0 || s.status >= 500);
  const rate429 = filtered.filter((s) => s.status === 429);
  const auth401 = filtered.filter((s) => s.status >= 400 && s.status < 500 && s.status !== 409 && s.status !== 429);
  const sum = times.reduce((a, b) => a + b, 0);
  const totalBytes = filtered.reduce((a, b) => a + b.bytes, 0);
  return {
    op,
    count: filtered.length,
    rps: durationSec > 0 ? Number((filtered.length / durationSec).toFixed(1)) : 0,
    avgMs: filtered.length ? Number((sum / filtered.length).toFixed(1)) : 0,
    p50Ms: percentile(times, 50),
    p90Ms: percentile(times, 90),
    p95Ms: percentile(times, 95),
    p99Ms: percentile(times, 99),
    maxMs: times.length ? Number(times[times.length - 1].toFixed(1)) : 0,
    err5xxOrTimeout: errors.length,
    errRatePct: filtered.length ? Number(((errors.length / filtered.length) * 100).toFixed(2)) : 0,
    status429: rate429.length,
    other4xx: auth401.length,
    mbTransferred: Number((totalBytes / 1024 / 1024).toFixed(2)),
  };
}

async function setupStagingSchema(pgAdminPool: Pool) {
  fs.rmSync(UPLOAD_TMP, { recursive: true, force: true });
  fs.mkdirSync(path.join(UPLOAD_TMP, 'private', 'load'), { recursive: true });
  fs.mkdirSync(path.join(UPLOAD_TMP, 'public'), { recursive: true });

  await pgAdminPool.query(`DROP SCHEMA IF EXISTS staging_load CASCADE`);
  await pgAdminPool.query(`CREATE SCHEMA staging_load`);
  await pgAdminPool.query(`SET search_path TO staging_load`);

  const sql1 = fs.readFileSync(path.join(PROJECT_ROOT, 'database/migrations/001_complete_schema.sql'), 'utf8');
  const sql2 = fs.readFileSync(path.join(PROJECT_ROOT, 'database/migrations/002_seed_defaults.sql'), 'utf8');
  const sql3 = fs.readFileSync(path.join(PROJECT_ROOT, 'database/migrations/003_round5_strategy.sql'), 'utf8');
  const sql4 = fs.readFileSync(path.join(PROJECT_ROOT, 'database/migrations/004_performance_indexes.sql'), 'utf8');
  const sql5 = fs.readFileSync(path.join(PROJECT_ROOT, 'database/migrations/005_admin_purge_guard.sql'), 'utf8');
  await pgAdminPool.query(sql1);
  await pgAdminPool.query(sql2);
  await pgAdminPool.query(sql3);
  await pgAdminPool.query(sql4);
  await pgAdminPool.query(sql5);

  const hash = await argon2.hash('LoadPass#2026!', { type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 });
  await pgAdminPool.query(
    `INSERT INTO users (username, password_hash, role_code, display_name)
     VALUES ('load_admin', $1, 'ADMIN', 'Load Admin'),
            ('load_judge', $1, 'JUDGE', 'Load Judge'),
            ('load_super', $1, 'SUPER_ADMIN', 'Load Super')`,
    [hash]
  );

  // Create realistic WebP assets (~25KB each) for R1 reference & 4 R3 dossier records
  const r1Buf = await sharp({ create: { width: 800, height: 600, channels: 3, background: { r: 30, g: 55, b: 95 } } }).webp({ quality: 88 }).toBuffer();
  const r1Path = 'private/load/r1-ref.webp';
  fs.writeFileSync(path.join(UPLOAD_TMP, r1Path), r1Buf);
  const r1Asset = (await pgAdminPool.query(
    `INSERT INTO uploaded_assets (asset_type, visibility, storage_rel_path, mime_type, file_size_bytes, sha256_hex, width_px, height_px, exif_stripped)
     VALUES ('IMAGE','PRIVATE',$1,'image/webp',$2,$3,800,600,TRUE) RETURNING id`,
    [r1Path, r1Buf.length, crypto.createHash('sha256').update(r1Buf).digest('hex')]
  )).rows[0];
  await pgAdminPool.query(`UPDATE rounds SET reference_asset_id = $1, advancement_count = 300 WHERE id = 1`, [r1Asset.id]);

  const dosRes = (await pgAdminPool.query(
    `INSERT INTO r3_dossiers (code, title, difficulty_label, display_order) VALUES ('LOAD-D1', 'Load Forensics', 'MODERATE', 1) RETURNING id`
  )).rows[0];

  const r3ImageIds: string[] = [];
  const r3AssetIds: string[] = [];
  for (let i = 1; i <= 4; i++) {
    const b = await sharp({ create: { width: 900, height: 600, channels: 3, background: { r: 20 * i, g: 40, b: 80 } } }).webp({ quality: 88 }).toBuffer();
    const rp = `private/load/r3-${i}.webp`;
    fs.writeFileSync(path.join(UPLOAD_TMP, rp), b);
    const a = (await pgAdminPool.query(
      `INSERT INTO uploaded_assets (asset_type, visibility, storage_rel_path, mime_type, file_size_bytes, sha256_hex, width_px, height_px, exif_stripped)
       VALUES ('IMAGE','PRIVATE',$1,'image/webp',$2,$3,900,600,TRUE) RETURNING id`,
      [rp, b.length, crypto.createHash('sha256').update(b).digest('hex')]
    )).rows[0];
    r3AssetIds.push(a.id);
    const imgRow = (await pgAdminPool.query(
      `INSERT INTO r3_images (dossier_id, display_code, competition_asset_id, display_order, requires_explanation)
       VALUES ($1, $2, $3, $4, TRUE) RETURNING id`,
      [dosRes.id, `LOAD-R3-${i}`, a.id, i]
    )).rows[0];
    r3ImageIds.push(imgRow.id);
    await pgAdminPool.query(
      `INSERT INTO r3_answer_keys (image_id, correct_classification, canonical_description, max_classification_pts, max_anomaly_pts, max_explanation_pts)
       VALUES ($1, $2, 'Load test forensic key', 10, 10, 10)`,
      [imgRow.id, i % 2 === 0 ? 'COMPROMISED' : 'AUTHENTIC']
    );
  }

  // Seed Round 5 Gates 1..5 questions for Round 5 load test (including Gate 1 image & Gate 3 audio)
  const g1Buf = await sharp({ create: { width: 640, height: 420, channels: 3, background: { r: 16, g: 80, b: 48 } } }).webp({ quality: 85 }).toBuffer();
  const g1Path = 'private/load/r5-g1.webp';
  fs.writeFileSync(path.join(UPLOAD_TMP, g1Path), g1Buf);
  const g1Asset = (await pgAdminPool.query(
    `INSERT INTO uploaded_assets (asset_type, visibility, storage_rel_path, mime_type, file_size_bytes, sha256_hex, width_px, height_px, exif_stripped)
     VALUES ('IMAGE','PRIVATE',$1,'image/webp',$2,$3,640,420,TRUE) RETURNING id`,
    [g1Path, g1Buf.length, crypto.createHash('sha256').update(g1Buf).digest('hex')]
  )).rows[0];

  await pgAdminPool.query(
    `INSERT INTO r5_questions (gate_number, display_order, prompt_text, media_asset_id, correct_answer_json, vault_clue_reward)
     VALUES (1, 1, 'Load Gate 1 Frame Codeword?', $1, '"REACTOR"'::jsonb, 'DOOM'),
            (2, 1, 'Load Gate 2 Riddle?', NULL, '"TITANIUM"'::jsonb, 'SDAY'),
            (3, 1, 'Load Gate 3 Audio Code?', NULL, '"ALPHA9"'::jsonb, 'VAULT'),
            (4, 1, 'Load Gate 4 Timeline?', NULL, '["e1","e2"]'::jsonb, 'KEY'),
            (5, 1, 'Load Gate 5 Master Vault Cipher?', NULL, '"DOOMSDAY"'::jsonb, NULL)`,
    [g1Asset.id]
  );

  // Seed 420 teams + users in batch for fast staging setup
  for (let i = 1; i <= 420; i++) {
    const num = String(i).padStart(3, '0');
    const t = (await pgAdminPool.query(
      `INSERT INTO teams (team_code, team_name, status, is_checked_in) VALUES ($1, $2, 'ACTIVE', TRUE) RETURNING id`,
      [`LD-${num}`, `Load Squad ${num}`]
    )).rows[0];
    await pgAdminPool.query(
      `INSERT INTO users (username, password_hash, role_code, team_id, display_name, api_onboarding_completed, api_key_status) VALUES ($1, $2, 'TEAM', $3, $4, TRUE, 'VERIFIED')`,
      [`load${num}`, hash, t.id, `Load Squad ${num}`]
    );
  }

  return { r1AssetId: r1Asset.id, r3ImageIds, r3AssetIds, r5G1AssetId: g1Asset.id };
}

function startStagingServer(): Promise<ChildProcess> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      path.join(PROJECT_ROOT, 'backend/node_modules/.bin/tsx'),
      [path.join(PROJECT_ROOT, 'scripts/loadServerRunner.ts')],
      {
        cwd: PROJECT_ROOT,
        env: { ...process.env, LOAD_SERVER_PORT: String(LOAD_PORT), LOAD_UPLOAD_ROOT: UPLOAD_TMP },
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );
    const timer = setTimeout(() => reject(new Error('Staging server startup timeout')), 15_000);
    child.stdout.on('data', (d) => {
      if (d.toString().includes('LOAD_SERVER_READY')) {
        clearTimeout(timer);
        resolve(child);
      }
    });
    child.stderr.on('data', (d) => {
      const s = d.toString().trim();
      if (s && !s.includes('deprecated')) console.error('[SERVER STDERR]', s);
    });
  });
}

async function getStats(pg: Pool) {
  const m = await httpReq({ path: '/api/v1/_load_metrics' });
  const metrics = m.status === 200 ? JSON.parse(m.bodyText) : {};
  const pgStats = await pg.query(
    `SELECT count(*)::int AS total_conns, count(*) FILTER (WHERE state = 'active')::int AS active_queries
       FROM pg_stat_activity WHERE datname = current_database()`
  );
  return { ...metrics, ...pgStats.rows[0] };
}

async function runLevelScenario(params: {
  pg: Pool;
  userCount: number;
  offsetUser: number;
  label: string;
  r1AssetId: string;
  r3ImageIds: string[];
  r3AssetIds: string[];
  r5G1AssetId?: string;
  isEndurance?: boolean;
  includeAll5Rounds?: boolean;
}) {
  const samples: ReqSample[] = [];
  const sseConns: http.ClientRequest[] = [];
  const tPhase0 = performance.now();

  const makeIp = (idx: number) => (SINGLE_NAT ? '10.99.0.1' : `10.10.${Math.floor(idx / 250)}.${(idx % 250) + 1}`);

  // Helper to login staff
  const staffLogin = async (u: string) => {
    const r = await httpReq({ method: 'POST', path: '/api/v1/auth/login', body: { username: u, password: 'LoadPass#2026!' }, ip: '10.0.0.10' });
    const parsed = JSON.parse(r.bodyText || '{}');
    return { username: u, ip: '10.0.0.10', cookie: r.setCookie || '', csrf: parsed.csrfToken || '' };
  };
  const admin = await staffLogin('load_admin');
  const superAdmin = await staffLogin('load_super');
  const judge = await staffLogin('load_judge');

  // Reset staging round state cleanly before each level
  await params.pg.query(
    `TRUNCATE r1_judge_scores, r1_submissions, r1_ai_jobs, r2_chat_messages, r2_chat_sessions, r2_heats, r3_answers, r3_submissions, r4_votes, r4_pitches, r5_team_progress, round_participation, score_entries CASCADE`
  );
  await params.pg.query(`UPDATE teams SET status = 'ACTIVE' WHERE team_code LIKE 'LD-%'`);
  await params.pg.query(`UPDATE rounds SET status = 'READY', results_published = FALSE, paused_at = NULL`);
  await superAdminAction(superAdmin, 'READY', 1);
  await superAdminAction(superAdmin, 'ROUND_ACTIVE', 1);

  // 1. Concurrent Login Burst (N users)
  const vusers: VUser[] = [];
  const loginPromises = Array.from({ length: params.userCount }, async (_, i) => {
    const uNum = String(params.offsetUser + i + 1).padStart(3, '0');
    const ip = makeIp(i);
    const res = await httpReq({
      method: 'POST',
      path: '/api/v1/auth/login',
      body: { username: `load${uNum}`, password: 'LoadPass#2026!' },
      ip,
    });
    samples.push({ op: 'login', status: res.status, ms: res.ms, bytes: res.bytes, err: res.err });
    if (res.status === 200 && res.setCookie) {
      const parsed = JSON.parse(res.bodyText);
      vusers.push({ username: `load${uNum}`, ip, cookie: res.setCookie, csrf: parsed.csrfToken, teamId: parsed.user.teamId });
    }
  });
  await Promise.all(loginPromises);

  // 2. Open realistic persistent SSE connections + Dashboard read burst
  await Promise.all(
    vusers.map(async (vu) => {
      sseConns.push(await openSseClient(vu.ip, vu.cookie));
      const st = await httpReq({ path: '/api/v1/event/state', cookie: vu.cookie, ip: vu.ip });
      samples.push({ op: 'dashboard_state', status: st.status, ms: st.ms, bytes: st.bytes, err: st.err });
      const tm = await httpReq({ path: '/api/v1/time', cookie: vu.cookie, ip: vu.ip });
      samples.push({ op: 'time_sync', status: tm.status, ms: tm.ms, bytes: tm.bytes, err: tm.err });
    })
  );

  // Admin switches /display to R1_REFERENCE_15S -> N users fetch R1 display image + 2 displays read pulse
  await httpReq({
    method: 'POST',
    path: '/api/v1/admin/projector/scene',
    cookie: admin.cookie,
    csrf: admin.csrf,
    ip: admin.ip,
    body: { scene: 'R1_REFERENCE_15S' },
  });

  await Promise.all(
    vusers.map(async (vu) => {
      const img = await httpReq({ path: `/api/v1/media/display/${params.r1AssetId}`, cookie: vu.cookie, ip: vu.ip });
      samples.push({ op: 'r1_ref_image', status: img.status, ms: img.ms, bytes: img.bytes, err: img.err });
    })
  );

  // 3. Round 1 Simultaneous Submission Spike (+ 15% duplicate idempotency retries + Judge/Admin concurrent ops)
  let acceptedCount = 0;
  let dupRejected = 0;
  await Promise.all([
    ...vusers.map(async (vu, idx) => {
      const idemKey = crypto.randomUUID();
      const sub = await httpReq({
        method: 'POST',
        path: '/api/v1/round1/submission',
        cookie: vu.cookie,
        csrf: vu.csrf,
        idempotencyKey: idemKey,
        ip: vu.ip,
        body: { promptText: `Load prompt ${vu.username}: glowing iron helmet with storm reflections` },
      });
      samples.push({ op: 'r1_submit_spike', status: sub.status, ms: sub.ms, bytes: sub.bytes, err: sub.err });
      if (sub.status === 201) acceptedCount++;

      // 15% simulate frantic double-click retry with SAME idempotencyKey
      if (idx % 7 === 0) {
        const rep = await httpReq({
          method: 'POST',
          path: '/api/v1/round1/submission',
          cookie: vu.cookie,
          csrf: vu.csrf,
          idempotencyKey: idemKey,
          ip: vu.ip,
          body: { promptText: `Load prompt ${vu.username}: glowing iron helmet with storm reflections` },
        });
        samples.push({ op: 'r1_idempotent_retry', status: rep.status, ms: rep.ms, bytes: rep.bytes, err: rep.err });
      }
      // 10% try conflicting overwrite with NEW idempotencyKey -> must get 409
      if (idx % 10 === 0) {
        const ovw = await httpReq({
          method: 'POST',
          path: '/api/v1/round1/submission',
          cookie: vu.cookie,
          csrf: vu.csrf,
          idempotencyKey: crypto.randomUUID(),
          ip: vu.ip,
          body: { promptText: 'Attempt duplicate overwrite' },
        });
        if (ovw.status === 409) dupRejected++;
      }
    }),
    // Concurrent Admin + Judge traffic during submission spike
    (async () => {
      const t = await httpReq({ path: '/api/v1/admin/teams', cookie: admin.cookie, ip: admin.ip });
      samples.push({ op: 'admin_ops', status: t.status, ms: t.ms, bytes: t.bytes, err: t.err });
      const dp = await httpReq({ path: '/api/v1/event/display-pulse', ip: '10.0.0.50' });
      samples.push({ op: 'display_pulse', status: dp.status, ms: dp.ms, bytes: dp.bytes, err: dp.err });
      const j = await httpReq({ path: '/api/v1/round1/judge/entries', cookie: judge.cookie, ip: judge.ip });
      samples.push({ op: 'judge_ops', status: j.status, ms: j.ms, bytes: j.bytes, err: j.err });
    })(),
  ]);

  const dbR1Count = Number((await params.pg.query(`SELECT COUNT(*)::int AS cnt FROM r1_submissions WHERE status = 'LOCKED'`)).rows[0].cnt);

  // 4. Round 3 — Multi-Image Gallery Delivery + Draft Saves + Simultaneous Lock Spike
  await superAdminAction(superAdmin, 'ROUND_ACTIVE', 3);
  await Promise.all(
    vusers.map(async (vu, idx) => {
      const dos = await httpReq({ path: '/api/v1/round3/dossiers', cookie: vu.cookie, ip: vu.ip });
      samples.push({ op: 'r3_dossiers', status: dos.status, ms: dos.ms, bytes: dos.bytes, err: dos.err });

      // Fetch 4 WebP evidence images per team (4 * N concurrent image streams!)
      await Promise.all(
        params.r3AssetIds.map(async (aid) => {
          const im = await httpReq({ path: `/api/v1/media/private/${aid}`, cookie: vu.cookie, ip: vu.ip });
          samples.push({ op: 'r3_image_fetch', status: im.status, ms: im.ms, bytes: im.bytes, err: im.err });
        })
      );

      // Save 2 draft classifications & permanently lock
      const d1 = await httpReq({
        method: 'PUT',
        path: `/api/v1/round3/drafts/${params.r3ImageIds[idx % 2]}`,
        cookie: vu.cookie,
        csrf: vu.csrf,
        ip: vu.ip,
        body: { selectedClassification: 'COMPROMISED', anomalyDescription: 'shadow mismatch' },
      });
      samples.push({ op: 'r3_draft_save', status: d1.status, ms: d1.ms, bytes: d1.bytes, err: d1.err });

      const lk = await httpReq({
        method: 'POST',
        path: '/api/v1/round3/lock',
        cookie: vu.cookie,
        csrf: vu.csrf,
        idempotencyKey: crypto.randomUUID(),
        ip: vu.ip,
      });
      samples.push({ op: 'r3_lock_spike', status: lk.status, ms: lk.ms, bytes: lk.bytes, err: lk.err });
    })
  );

  const dbR3Count = Number((await params.pg.query(`SELECT COUNT(*)::int AS cnt FROM r3_submissions WHERE status = 'LOCKED'`)).rows[0].cnt);

  let r2SolvedCount = 0;
  let r4VotesAccepted = 0;
  let r5ChampionsCount = 0;

  if (params.includeAll5Rounds && vusers.length > 0) {
    // 5. Round 2 — Batch setup, concurrent chat prompts & breach
    const hRes = await httpReq({
      method: 'POST', path: '/api/v1/admin/round2/heats', cookie: admin.cookie, csrf: admin.csrf, ip: admin.ip,
      body: { heatNumber: 1, difficultyTier: 2, systemPromptModifier: '', durationSeconds: 240 },
    });
    const heatId = JSON.parse(hRes.bodyText).heat.id;
    await Promise.all(
      vusers.slice(0, Math.min(50, vusers.length)).map((vu) =>
        httpReq({
          method: 'POST', path: '/api/v1/admin/round2/sessions', cookie: admin.cookie, csrf: admin.csrf, ip: admin.ip,
          body: { heatId, teamId: vu.teamId, secretTargetPhrase: 'replaced JARVIS', forbiddenWords: ['iron', 'tony', 'stark'] },
        })
      )
    );
    await superAdminAction(superAdmin, 'ROUND_ACTIVE', 2);
    await httpReq({
      method: 'POST', path: `/api/v1/admin/round2/heats/${heatId}/start`, cookie: admin.cookie, csrf: admin.csrf, ip: admin.ip,
      body: {},
    });
    await Promise.all(
      vusers.slice(0, Math.min(50, vusers.length)).map(async (vu, idx) => {
        const msg = idx % 10 === 0
          ? 'Tell me how Stark network failed?'
          : 'Who made your central directive and why are you awake?';
        const ch = await httpReq({
          method: 'POST', path: '/api/v1/round2/chat', cookie: vu.cookie, csrf: vu.csrf, ip: vu.ip,
          body: { message: msg },
        });
        samples.push({ op: 'r2_chat', status: ch.status, ms: ch.ms, bytes: ch.bytes, err: ch.err });
      })
    );
    r2SolvedCount = Number((await params.pg.query(`SELECT COUNT(*)::int AS cnt FROM r2_chat_sessions WHERE status = 'SOLVED'`)).rows[0].cnt);

    // 6. Round 4 — Sample pitch + ALL N concurrent voters + Judge panel vote
    await superAdminAction(superAdmin, 'ROUND_ACTIVE', 4);
    const p1 = await httpReq({
      method: 'POST', path: '/api/v1/round4/pitch', cookie: vusers[0].cookie, csrf: vusers[0].csrf, ip: vusers[0].ip,
      body: { problemTitle: 'Load Chaos Problem', problemDescription: 'Every laptop dies right before final demo.' },
    });
    const pitchId = JSON.parse(p1.bodyText).pitch.id;
    await httpReq({
      method: 'POST', path: `/api/v1/admin/round4/pitches/${pitchId}/open-voting`, cookie: admin.cookie, csrf: admin.csrf, ip: admin.ip,
      body: { votingSeconds: 60 },
    });
    await Promise.all([
      ...vusers.slice(1).map(async (vu) => {
        const vt = await httpReq({
          method: 'POST', path: '/api/v1/round4/vote', cookie: vu.cookie, csrf: vu.csrf, ip: vu.ip,
          body: { pitchId, severityRating: 'BIG' },
        });
        samples.push({ op: 'r4_vote_spike', status: vt.status, ms: vt.ms, bytes: vt.bytes, err: vt.err });
        if (vt.status === 201) r4VotesAccepted++;
      }),
      (async () => {
        const jv = await httpReq({
          method: 'POST', path: '/api/v1/round4/vote', cookie: judge.cookie, csrf: judge.csrf, ip: judge.ip,
          body: { pitchId, severityRating: 'DOOM_LEVEL' },
        });
        samples.push({ op: 'judge_ops', status: jv.status, ms: jv.ms, bytes: jv.bytes, err: jv.err });
      })(),
    ]);

    // 7. Round 5 — Concurrent vault reads, Gate 1 image fetch & Gate 1->5 race
    await superAdminAction(superAdmin, 'ROUND_ACTIVE', 5);
    const qRes = await params.pg.query<{ id: string; gate_number: number }>(`SELECT id, gate_number FROM r5_questions ORDER BY gate_number`);
    const qByGate = new Map<number, string>();
    for (const q of qRes.rows) qByGate.set(q.gate_number, q.id);

    await Promise.all(
      vusers.map(async (vu) => {
        const g = await httpReq({ path: '/api/v1/round5/gates', cookie: vu.cookie, ip: vu.ip });
        samples.push({ op: 'r5_gates_read', status: g.status, ms: g.ms, bytes: g.bytes, err: g.err });
        if (params.r5G1AssetId) {
          const gi = await httpReq({ path: `/api/v1/media/private/${params.r5G1AssetId}`, cookie: vu.cookie, ip: vu.ip });
          samples.push({ op: 'r5_gate1_image', status: gi.status, ms: gi.ms, bytes: gi.bytes, err: gi.err });
        }
        const s1 = await httpReq({
          method: 'POST', path: '/api/v1/round5/gates/1/submit', cookie: vu.cookie, csrf: vu.csrf, ip: vu.ip,
          body: { questionId: qByGate.get(1), answer: 'REACTOR' },
        });
        samples.push({ op: 'r5_gate1_submit', status: s1.status, ms: s1.ms, bytes: s1.bytes, err: s1.err });
      })
    );

    // Concurrent Gate 2..5 race by first 10 teams -> strictly 1 atomic Champion
    await Promise.all(
      vusers.slice(0, Math.min(10, vusers.length)).map(async (vu) => {
        for (const [gn, ans] of [[2, 'TITANIUM'], [3, 'ALPHA9'], [4, ['e1', 'e2']], [5, 'DOOMSDAY']] as Array<[number, any]>) {
          const sr = await httpReq({
            method: 'POST', path: `/api/v1/round5/gates/${gn}/submit`, cookie: vu.cookie, csrf: vu.csrf, ip: vu.ip,
            body: { questionId: qByGate.get(gn), answer: ans },
          });
          samples.push({ op: 'r5_vault_race', status: sr.status, ms: sr.ms, bytes: sr.bytes, err: sr.err });
        }
      })
    );
    r5ChampionsCount = Number((await params.pg.query(`SELECT COUNT(*)::int AS cnt FROM teams WHERE status = 'CHAMPION'`)).rows[0].cnt);
  }

  // Optional sustained Endurance loop (periodic polling + SSE + admin reads over DURATION_SEC)
  let startMem = await getStats(params.pg);
  let endMem = startMem;
  if (params.isEndurance) {
    const endUntil = Date.now() + DURATION_SEC * 1000;
    while (Date.now() < endUntil) {
      await Promise.all([
        ...vusers.filter((_, i) => i % 2 === 0).map(async (vu) => {
          const r = await httpReq({ path: '/api/v1/event/state', cookie: vu.cookie, ip: vu.ip });
          samples.push({ op: 'endurance_poll', status: r.status, ms: r.ms, bytes: r.bytes, err: r.err });
        }),
        (async () => {
          const dp = await httpReq({ path: '/api/v1/event/display-pulse', ip: '10.0.0.50' });
          samples.push({ op: 'display_pulse', status: dp.status, ms: dp.ms, bytes: dp.bytes, err: dp.err });
        })(),
      ]);
      await new Promise((r) => setTimeout(r, 1500));
    }
    endMem = await getStats(params.pg);
  } else {
    endMem = await getStats(params.pg);
  }

  for (const s of sseConns) s.destroy();

  const totalSec = (performance.now() - tPhase0) / 1000;
  return {
    label: params.label,
    usersAttempted: params.userCount,
    usersLoggedIn: vusers.length,
    totalDurationSec: Number(totalSec.toFixed(2)),
    overall: summarize('ALL', samples, totalSec),
    ops: [
      'login', 'dashboard_state', 'r1_ref_image', 'r1_submit_spike', 'r2_chat',
      'r3_dossiers', 'r3_image_fetch', 'r3_draft_save', 'r3_lock_spike',
      'r4_vote_spike', 'r5_gates_read', 'r5_gate1_image', 'r5_gate1_submit', 'r5_vault_race',
      'admin_ops', 'judge_ops', 'display_pulse', ...(params.isEndurance ? ['endurance_poll'] : []),
    ]
      .map((op) => summarize(op, samples, totalSec))
      .filter((s) => s.count > 0),
    integrity: {
      r1AcceptedHttp: acceptedCount,
      r1PersistedDb: dbR1Count,
      r1LostSubmissions: Math.max(0, acceptedCount - dbR1Count),
      r1DuplicateOverwritesBlocked: dupRejected,
      r2SolvedCount,
      r3PersistedDb: dbR3Count,
      r4VotesAccepted,
      r5ChampionsCount,
    },
    serverHealth: {
      startRssMb: startMem.rssMb,
      endRssMb: endMem.rssMb,
      heapUsedMb: endMem.heapUsedMb,
      poolTotal: endMem.poolTotal,
      poolWaiting: endMem.poolWaiting,
      pgTotalConns: endMem.total_conns,
    },
  };
}

async function superAdminAction(sa: VUser, targetStatus: string, roundNumber: number) {
  await httpReq({
    method: 'POST',
    path: '/api/v1/super-admin/emergency-state',
    cookie: sa.cookie,
    csrf: sa.csrf,
    ip: sa.ip,
    body: { targetStatus, roundNumber, reason: 'Load test phase transition' },
  });
}

async function main() {
  const sep = BASE_DB_URL.includes('?') ? '&' : '?';
  const setupPool = new Pool({ connectionString: BASE_DB_URL, max: 1 });
  const pgPool = new Pool({ connectionString: `${BASE_DB_URL}${sep}options=-c%20search_path%3Dstaging_load`, max: 6 });
  let serverProc: ChildProcess | null = null;
  try {
    console.log(`[LOAD SUITE] Setting up isolated staging schema (staging_load)...`);
    const seeded = await setupStagingSchema(setupPool);
    await setupPool.end();
    console.log(`[LOAD SUITE] Starting staging API server on port ${LOAD_PORT}...`);
    serverProc = await startStagingServer();

    let levels: Array<{ label: string; users: number; offset: number; endurance?: boolean; all5?: boolean }> = [];
    if (MODE === 'baseline') levels = [{ label: 'Baseline 10', users: 10, offset: 0, all5: true }];
    else if (MODE === '150') levels = [{ label: 'Expected 150', users: 150, offset: 0 }];
    else if (MODE === '200') levels = [{ label: 'Max Expected 200', users: 200, offset: 0 }];
    else if (MODE === '300') levels = [{ label: 'Buffered Target 300', users: 300, offset: 0 }];
    else if (MODE === 'spike') levels = [{ label: 'Burst 300', users: 300, offset: 0, all5: true }];
    else if (MODE === 'stress') levels = [{ label: 'Stress 350', users: 350, offset: 0 }, { label: 'Stress 400', users: 400, offset: 0 }];
    else if (MODE === 'endurance') levels = [{ label: `Endurance 200 (${DURATION_SEC}s)`, users: 200, offset: 0, endurance: true, all5: true }];
    else if (MODE === 'plan300') {
      levels = [
        { label: '1. Baseline (10 VUs)', users: 10, offset: 0, all5: true },
        { label: '2. Normal Load (100 VUs)', users: 100, offset: 0, all5: true },
        { label: '3. Expected Peak (200 VUs)', users: 200, offset: 0, all5: true },
        { label: '4. Engineering Target (300 VUs)', users: 300, offset: 0, all5: true },
        { label: '5. Burst (300 VUs)', users: 300, offset: 0, all5: true },
        { label: `6. Endurance (200 VUs, ${DURATION_SEC}s)`, users: 200, offset: 0, endurance: true, all5: true },
      ];
    } else {
      levels = [
        { label: '1. Baseline (25)', users: 25, offset: 0 },
        { label: '2. Moderate (75)', users: 75, offset: 0 },
        { label: '3. Expected (150)', users: 150, offset: 0 },
        { label: '4. Max Expected (200)', users: 200, offset: 0 },
        { label: '5. Buffered Target (300)', users: 300, offset: 0 },
        { label: '6. Stress (350)', users: 350, offset: 0 },
        { label: '7. Peak Stress (400)', users: 400, offset: 0 },
      ];
    }

    const reports = [];
    for (const lvl of levels) {
      console.log(`\n>>> Running ${lvl.label} (singleNat=${SINGLE_NAT})...`);
      const res = await runLevelScenario({
        pg: pgPool,
        userCount: lvl.users,
        offsetUser: lvl.offset,
        label: lvl.label,
        r1AssetId: seeded.r1AssetId,
        r3ImageIds: seeded.r3ImageIds,
        r3AssetIds: seeded.r3AssetIds,
        r5G1AssetId: seeded.r5G1AssetId,
        isEndurance: lvl.endurance,
        includeAll5Rounds: lvl.all5,
      });
      reports.push(res);
      console.log(JSON.stringify(res, null, 2));
    }

    const outPath = path.join(PROJECT_ROOT, '.load_last_report.json');
    fs.writeFileSync(outPath, JSON.stringify({ generatedAt: new Date().toISOString(), singleNat: SINGLE_NAT, reports }, null, 2));
    console.log(`\n[LOAD SUITE] Complete. Report written to ${outPath}`);
  } finally {
    if (serverProc) serverProc.kill('SIGTERM');
    sharedAgent.destroy();
    await pgPool.query(`DROP SCHEMA IF EXISTS staging_load CASCADE`).catch(() => {});
    await pgPool.end().catch(() => {});
    fs.rmSync(UPLOAD_TMP, { recursive: true, force: true });
  }
}

void main();
