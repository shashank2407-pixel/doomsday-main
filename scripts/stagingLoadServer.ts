// Isolated Staging Server for 10–300 VU Load, Burst, Endurance & Concurrency Benchmarking
// Uses PGlite + full migrations (001–013) + isolated /tmp uploads. NEVER touches production.
if (!process.env.UV_THREADPOOL_SIZE) {
  process.env.UV_THREADPOOL_SIZE = '8';
}

import fs from 'fs';
import path from 'path';
import { monitorEventLoopDelay } from 'perf_hooks';
import argon2 from '../backend/node_modules/argon2';
import sharp from '../backend/node_modules/sharp';
import { PGlite } from '../backend/node_modules/@electric-sql/pglite';

const PROJECT_ROOT = path.resolve(__dirname, '..');
const PORT = Number(process.env.STAGING_LOAD_PORT || 4195);
const UPLOAD_DIR = path.resolve('/tmp', 'doomsday_staging_load_uploads');

interface SqlStats {
  totalQueries: number;
  totalSqlMs: number;
  slowQueries: number;
  errors: number;
  byKind: Record<string, { count: number; totalMs: number }>;
}

const sqlStats: SqlStats = {
  totalQueries: 0,
  totalSqlMs: 0,
  slowQueries: 0,
  errors: 0,
  byKind: {},
};

function classifySql(sql: string): string {
  const s = sql.trim().slice(0, 48).toUpperCase();
  if (s.startsWith('SELECT')) return 'SELECT';
  if (s.startsWith('INSERT')) return 'INSERT';
  if (s.startsWith('UPDATE')) return 'UPDATE';
  if (s.startsWith('DELETE')) return 'DELETE';
  return 'OTHER';
}

async function main() {
  fs.rmSync(UPLOAD_DIR, { recursive: true, force: true });
  fs.mkdirSync(path.join(UPLOAD_DIR, 'public'), { recursive: true });
  fs.mkdirSync(path.join(UPLOAD_DIR, 'private'), { recursive: true });

  process.env.NODE_ENV = 'production';
  process.env.PORT = String(PORT);
  process.env.FRONTEND_ORIGIN = `http://127.0.0.1:${PORT}`;
  process.env.UPLOAD_ROOT = UPLOAD_DIR;
  process.env.SERVE_FRONTEND = 'true';
  process.env.AUTO_MIGRATE = 'false';
  process.env.TEXT_AI_PRIMARY = 'simulation';
  process.env.TEXT_AI_FALLBACK = 'simulation';
  process.env.IMAGE_AI_PROVIDER = 'manual';
  process.env.SESSION_SECRET = 'staging_load_isolated_secret_key_64_chars_minimum_do_not_use_in_prod';
  process.env.GEMINI_KEY_ENCRYPTION_SECRET = 'staging_load_aes_gcm_32byte_secret_key_for_isolated_tests_only!';

  // Controlled external AI HTTP mock for staging load tests (zero external quota burned)
  const mockPngBuf = await sharp({
    create: { width: 64, height: 64, channels: 3, background: { r: 22, g: 163, b: 74 } },
  }).png().toBuffer();
  const mockPngB64 = mockPngBuf.toString('base64');

  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = typeof input === 'string' ? input : String(input?.url ?? '');
    const bodyStr = typeof init?.body === 'string' ? init.body : '';
    if (url.includes('generativelanguage.googleapis.com')) {
      await new Promise((r) => setTimeout(r, 15));
      if (url.includes('image') || bodyStr.includes('IMAGE')) {
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [{ inlineData: { mimeType: 'image/png', data: mockPngB64 } }],
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [{ text: 'Staging mock response: analyze the timestamp offset and physical seal integrity carefully.' }],
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return realFetch(input, init);
  }) as typeof fetch;

  const { setTestDbExecutor } = await import('../backend/src/db/pool');
  const pg = new PGlite();

  const wrapQuery = async (runner: any, text: string, params?: any[]) => {
    const t0 = performance.now();
    try {
      const res = await runner.query(text, params);
      const ms = performance.now() - t0;
      sqlStats.totalQueries += 1;
      sqlStats.totalSqlMs += ms;
      if (ms > 20) sqlStats.slowQueries += 1;
      const k = classifySql(text);
      if (!sqlStats.byKind[k]) sqlStats.byKind[k] = { count: 0, totalMs: 0 };
      sqlStats.byKind[k].count += 1;
      sqlStats.byKind[k].totalMs += ms;
      return res;
    } catch (err) {
      sqlStats.errors += 1;
      throw err;
    }
  };

  setTestDbExecutor({
    query: (text, params) => wrapQuery(pg, text, params) as any,
    withTransaction: (fn) =>
      pg.transaction((tx) => {
        const txProxy = {
          query: (text: string, params?: any[]) => wrapQuery(tx, text, params),
        };
        return fn(txProxy as any);
      }),
  });

  const migrationsDir = path.join(PROJECT_ROOT, 'database/migrations');
  const files = fs.readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort();
  for (const file of files) {
    const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
    await pg.exec(sql);
  }

  // Seed staff + 75 squads x 4 members (= 300 distinct TEAM VUs) + test/staging assets
  const staffHash = await argon2.hash('LoadStaff#2026!', {
    type: argon2.argon2id,
    memoryCost: 19456,
    timeCost: 2,
    parallelism: 1,
  });
  const teamHash = await argon2.hash('LoadPass#2026!', {
    type: argon2.argon2id,
    memoryCost: 19456,
    timeCost: 2,
    parallelism: 1,
  });

  await pg.query(
    `INSERT INTO users (username, password_hash, role_code, display_name)
     VALUES ('load_super', $1, 'SUPER_ADMIN', 'Load Super Admin'),
            ('load_admin1', $1, 'ADMIN', 'Load Admin 1'),
            ('load_admin2', $1, 'ADMIN', 'Load Admin 2'),
            ('load_judge1', $1, 'JUDGE', 'Load Judge 1'),
            ('load_judge2', $1, 'JUDGE', 'Load Judge 2')`,
    [staffHash]
  );

  // Seed 75 squads x 4 members = 300 participant accounts (with verified Gemini key flag for gate testing)
  const { encryptVaultSecret } = await import('../backend/src/services/shared/cryptoVault');
  const encKey = encryptVaultSecret('AIzaSyStagingMockLoadTestKey0000000000000001');

  for (let s = 1; s <= 75; s++) {
    const teamCode = `SQ-${String(s).padStart(3, '0')}`;
    const tRes = await pg.query<{ id: string }>(
      `INSERT INTO teams (team_code, team_name, status, is_checked_in)
       VALUES ($1, $2, 'ACTIVE', TRUE)
       RETURNING id`,
      [teamCode, `Load Squad ${s}`]
    );
    const teamId = tRes.rows[0].id;
    let firstUserId: string | null = null;
    for (let m = 1; m <= 4; m++) {
      const globalIdx = (s - 1) * 4 + m;
      const uname = `load${String(globalIdx).padStart(3, '0')}`;
      const uRes = await pg.query<{ id: string }>(
        `INSERT INTO users (
           username, password_hash, role_code, team_id, display_name,
           api_onboarding_completed, api_key_status,
           gemini_image_verified, gemini_image_model
         )
         VALUES ($1, $2, 'TEAM', $3, $4, TRUE, 'VERIFIED', TRUE, 'gemini-2.5-flash-image')
         RETURNING id`,
        [uname, teamHash, teamId, `Agent ${globalIdx} (SQ-${s})`]
      );
      const uid = uRes.rows[0].id;
      if (!firstUserId) firstUserId = uid;
      await pg.query(
        `INSERT INTO participant_gemini_keys (user_id, encrypted_key, key_iv, key_auth_tag, key_fingerprint, verified_model, verified_at, verified_image_model, image_verified_at)
         VALUES ($1, $2, $3, $4, $5, 'gemini-2.5-flash-lite', NOW(), 'gemini-2.5-flash-image', NOW())`,
        [uid, encKey.encryptedSecret, encKey.ivHex, encKey.authTagHex, encKey.fingerprintHex]
      );
    }
    await pg.query(`UPDATE teams SET designated_submitter_user_id = $1 WHERE id = $2`, [firstUserId, teamId]);
  }

  const { createApp } = await import('../backend/src/app');
  const { ensureDefaultRound1CuratedScene } = await import('../backend/src/routes/adminRoutes');
  const { ensureDefaultRound3DossierArchive } = await import('../backend/src/services/round3Service');
  const { startRound3DeadlineSweeper } = await import('../backend/src/services/round3BureauService');
  const { autoFinalizeExpiredRound5Runs } = await import('../backend/src/services/round5OverhaulService');
  const { sseHub } = await import('../backend/src/services/shared/sseHubService');

  await ensureDefaultRound1CuratedScene();
  await ensureDefaultRound3DossierArchive();

  const loopMonitor = monitorEventLoopDelay({ resolution: 10 });
  loopMonitor.enable();

  const app = createApp();
  startRound3DeadlineSweeper();
  const r5Timer = setInterval(() => {
    void autoFinalizeExpiredRound5Runs('DEADLINE_T0_REACHED').catch(() => {});
  }, 5000);
  r5Timer.unref();

  app.get('/api/v1/_staging/metrics', (_req: any, res: any) => {
    const mem = process.memoryUsage();
    const cpu = process.cpuUsage();
    res.json({
      rssMb: Number((mem.rss / 1024 / 1024).toFixed(1)),
      heapUsedMb: Number((mem.heapUsed / 1024 / 1024).toFixed(1)),
      heapTotalMb: Number((mem.heapTotal / 1024 / 1024).toFixed(1)),
      cpuUserMs: Math.round(cpu.user / 1000),
      cpuSystemMs: Math.round(cpu.system / 1000),
      eventLoopP50Ms: Number((loopMonitor.percentile(50) / 1e6).toFixed(2)),
      eventLoopP95Ms: Number((loopMonitor.percentile(95) / 1e6).toFixed(2)),
      eventLoopP99Ms: Number((loopMonitor.percentile(99) / 1e6).toFixed(2)),
      eventLoopMaxMs: Number((loopMonitor.max / 1e6).toFixed(2)),
      sseClients: sseHub.getConnectedCount(),
      sql: {
        totalQueries: sqlStats.totalQueries,
        totalSqlMs: Number(sqlStats.totalSqlMs.toFixed(1)),
        avgSqlMs: sqlStats.totalQueries > 0 ? Number((sqlStats.totalSqlMs / sqlStats.totalQueries).toFixed(2)) : 0,
        slowQueries: sqlStats.slowQueries,
        errors: sqlStats.errors,
        byKind: sqlStats.byKind,
      },
    });
  });

  app.post('/api/v1/_staging/reset-metrics', (_req: any, res: any) => {
    sqlStats.totalQueries = 0;
    sqlStats.totalSqlMs = 0;
    sqlStats.slowQueries = 0;
    sqlStats.errors = 0;
    sqlStats.byKind = {};
    loopMonitor.reset();
    res.json({ ok: true });
  });

  app.get('/api/v1/_staging/state-counts', async (_req: any, res: any) => {
    try {
      const [r1, r2, r3t, r3b, r4v, r5c, r3Img] = await Promise.all([
        pg.query(`SELECT COUNT(*)::int AS cnt FROM r1_submissions WHERE status = 'LOCKED'`),
        pg.query(`SELECT COUNT(*)::int AS cnt FROM r2_challenge_breach_states`),
        pg.query(`SELECT COUNT(*)::int AS cnt FROM r3_submissions WHERE status = 'LOCKED'`),
        pg.query(`SELECT COUNT(*)::int AS cnt FROM r3_bureau_submissions`),
        pg.query(`SELECT COUNT(*)::int AS cnt FROM r4_votes`),
        pg.query(`SELECT COUNT(*)::int AS cnt FROM teams WHERE status = 'CHAMPION'`),
        pg.query(`SELECT id, competition_asset_id FROM r3_images WHERE is_active = TRUE ORDER BY display_order ASC LIMIT 10`),
      ]);
      const r1Ref = (await pg.query(`SELECT reference_asset_id FROM rounds WHERE id = 1`)).rows[0]?.reference_asset_id ?? null;
      const r5Q = (await pg.query(`SELECT id, gate_number FROM r5_questions WHERE is_active = TRUE ORDER BY gate_number ASC`)).rows;
      res.json({
        counts: {
          r1Locked: r1.rows[0].cnt,
          r2Breaches: r2.rows[0].cnt,
          r3TriageLocked: r3t.rows[0].cnt,
          r3BureauSubs: r3b.rows[0].cnt,
          r4Votes: r4v.rows[0].cnt,
          r5Champions: r5c.rows[0].cnt,
        },
        assets: {
          r1RefAssetId: r1Ref,
          r3Images: r3Img.rows,
          r5Questions: r5Q,
        },
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/v1/_staging/reset-round-data', async (_req: any, res: any) => {
    try {
      await pg.exec(`
        SET LOCAL app.allow_admin_purge = 'on';
        TRUNCATE r1_bonus_point_awards, r1_ai_chat_messages, r1_generations, r1_generation_sessions,
                 r1_judge_scores, r1_ai_jobs, r1_submissions,
                 r2_judge_score_audits, r2_judge_evaluations, r2_ai_evaluations, r2_challenge_breach_turns,
                 r2_challenge_breach_states, r2_challenge_ai_turns, r2_challenge_responses, r2_team_runs,
                 r2_chat_messages, r2_chat_sessions, r2_heats,
                 r3_bureau_judge_audits, r3_bureau_ai_grading_jobs, r3_bureau_submissions, r3_bureau_ai_conversations,
                 r3_bureau_team_workspaces, r3_answers, r3_submissions,
                 r4_votes, r4_pitches,
                 r5_ai_tutor_turns, r5_idempotency_keys, r5_squad_drafts, r5_team_progress, r5_tactical_state,
                 round_participation, score_entries CASCADE;
        UPDATE teams SET status = 'ACTIVE', is_checked_in = TRUE;
        UPDATE rounds SET status = 'READY', results_published = FALSE, paused_at = NULL,
          config_json = CASE WHEN id = 1 THEN COALESCE(config_json, '{}'::jsonb) || '{"max_generations":5}'::jsonb ELSE config_json END;
        UPDATE event_state SET global_status = 'READY', active_round_number = 1, projector_scene = 'EVENT_OPENING', version = version + 1;
      `);
      const { invalidateSnapshotCache } = await import('../backend/src/services/shared/stateMachineService');
      const { resetRound2RuntimeStateForTests } = await import('../backend/src/services/round2Service');
      invalidateSnapshotCache();
      resetRound2RuntimeStateForTests();
      res.json({ ok: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/v1/_staging/shutdown', (_req: any, res: any) => {
    res.json({ ok: true });
    setImmediate(async () => {
      server.close(async () => {
        await pg.close().catch(() => {});
        process.exit(0);
      });
      setTimeout(() => process.exit(0), 1000).unref();
    });
  });

  const server = app.listen(PORT, '127.0.0.1', 2048, () => {
    console.log(`STAGING_LOAD_SERVER_READY port=${PORT}`);
  });
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;
  server.requestTimeout = 30_000;

  const shutdown = async () => {
    server.close(async () => {
      await pg.close().catch(() => {});
      process.exit(0);
    });
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

void main();
