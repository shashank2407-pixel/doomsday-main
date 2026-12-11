import fs from 'fs';
import path from 'path';
import { PGlite } from '../backend/node_modules/@electric-sql/pglite';

const PROJECT_ROOT = path.resolve(__dirname, '..');
const PORT = Number(process.env.LOCAL_PORT || 4199);
const PG_DATA_DIR = path.join(PROJECT_ROOT, '.local-pgdata');
const UPLOAD_DIR = path.join(PROJECT_ROOT, 'uploads');

async function main() {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('localServer.ts is for local development/preview only. Use PostgreSQL + node backend/dist/index.js in production.');
  }

  fs.mkdirSync(PG_DATA_DIR, { recursive: true });
  fs.mkdirSync(path.join(UPLOAD_DIR, 'public'), { recursive: true });
  fs.mkdirSync(path.join(UPLOAD_DIR, 'private'), { recursive: true });

  // Configure environment BEFORE dynamically importing backend modules
  process.env.NODE_ENV = 'development';
  process.env.PORT = String(PORT);
  process.env.FRONTEND_ORIGIN = `http://localhost:${PORT}`;
  process.env.UPLOAD_ROOT = UPLOAD_DIR;
  process.env.SERVE_FRONTEND = 'true';
  process.env.TEXT_AI_PRIMARY = process.env.TEXT_AI_PRIMARY || (process.env.GEMINI_API_KEY ? 'gemini' : 'simulation');
  process.env.TEXT_AI_FALLBACK = process.env.TEXT_AI_FALLBACK || 'simulation';
  process.env.IMAGE_AI_PROVIDER = process.env.IMAGE_AI_PROVIDER || 'manual';
  process.env.SESSION_SECRET =
    process.env.SESSION_SECRET || 'local_preview_secret_key_64_chars_minimum_do_not_use_in_production';

  const { setTestDbExecutor } = await import('../backend/src/db/pool');
  const pg = new PGlite(PG_DATA_DIR);
  setTestDbExecutor({
    query: (text, params) => pg.query(text, params) as any,
    withTransaction: (fn) => pg.transaction((tx) => fn(tx as any)),
  });

  await pg.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      filename TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  const appliedRes = await pg.query<{ filename: string }>('SELECT filename FROM schema_migrations');
  const applied = new Set(appliedRes.rows.map((r) => r.filename));
  const migrationsDir = path.join(PROJECT_ROOT, 'database/migrations');
  const files = fs.readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort();

  for (const file of files) {
    if (applied.has(file)) continue;
    console.log(`[LOCAL] Applying migration ${file}...`);
    const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
    await pg.exec(sql);
    await pg.query('INSERT INTO schema_migrations (filename) VALUES ($1) ON CONFLICT DO NOTHING', [file]);
  }

  const userCountRes = await pg.query<{ cnt: number }>('SELECT COUNT(*)::int AS cnt FROM users');
  if ((userCountRes.rows[0]?.cnt ?? 0) === 0) {
    console.log('[LOCAL] Seeding initial local accounts (superadmin, admin1, judge1, doom01..doom06)...');
    const { hashPassword } = await import('../backend/src/services/shared/authService');
    const [saHash, adminHash, judgeHash, teamHash] = await Promise.all([
      hashPassword('DoomSuper#2026!'),
      hashPassword('DoomAdmin#2026!'),
      hashPassword('DoomJudge#2026!'),
      hashPassword('SquadPass#2026!'),
    ]);

    await pg.query(
      `INSERT INTO users (username, password_hash, role_code, display_name)
       VALUES ('superadmin', $1, 'SUPER_ADMIN', 'Director Fury'),
              ('admin1', $2, 'ADMIN', 'Iron Man Ops'),
              ('judge1', $3, 'JUDGE', 'Hawkeye Judge')
       ON CONFLICT (username) DO NOTHING`,
      [saHash, adminHash, judgeHash]
    );

    for (let i = 1; i <= 6; i++) {
      const code = `DOOM-0${i}`;
      const name = `Avengers Squad ${i}`;
      const uname = `doom0${i}`;
      const tRes = await pg.query<{ id: string }>(
        `INSERT INTO teams (team_code, team_name, status, is_checked_in)
         VALUES ($1, $2, 'ACTIVE', TRUE)
         ON CONFLICT (team_code) DO UPDATE SET team_name = EXCLUDED.team_name
         RETURNING id`,
        [code, name]
      );
      await pg.query(
        `INSERT INTO users (username, password_hash, role_code, team_id, display_name)
         VALUES ($1, $2, 'TEAM', $3, $4)
         ON CONFLICT (username) DO NOTHING`,
        [uname, teamHash, tRes.rows[0].id, name]
      );
    }
  }

  const { createApp } = await import('../backend/src/app');
  const { ensureDefaultRound1CuratedScene } = await import('../backend/src/routes/adminRoutes');
  const { ensureDefaultRound3DossierArchive } = await import('../backend/src/services/round3Service');
  await ensureDefaultRound1CuratedScene().catch(() => {});
  await ensureDefaultRound3DossierArchive().catch(() => {});
  const app = createApp();

  const server = app.listen(PORT, '127.0.0.1', () => {
    console.log(`LOCAL_SERVER_READY url=http://localhost:${PORT}`);
    console.log(`Display screen: http://localhost:${PORT}/display`);
  });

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
