import fs from 'fs/promises';
import path from 'path';
import { env } from '../config/env';
import { getPool, withTransaction } from './pool';
import { hashPassword } from '../services/shared/authService';

/**
 * Applies all unapplied SQL migrations in database/migrations safely under an advisory lock.
 */
export async function runMigrations(): Promise<void> {
  const pool = getPool();
  const migrationsDir = path.resolve(env.PROJECT_ROOT, 'database/migrations');
  const files = (await fs.readdir(migrationsDir)).filter((f) => f.endsWith('.sql')).sort();

  await withTransaction(async (client) => {
    await client.query(`SELECT pg_advisory_xact_lock(884201)`);
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        filename TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    const appliedRes = await client.query<{ filename: string }>('SELECT filename FROM schema_migrations');
    const applied = new Set(appliedRes.rows.map((r) => r.filename));

    for (const file of files) {
      if (applied.has(file)) continue;
      const sql = await fs.readFile(path.join(migrationsDir, file), 'utf8');
      console.log(`[MIGRATE] Applying ${file}...`);
      await client.query(sql);
      await client.query('INSERT INTO schema_migrations (filename) VALUES ($1) ON CONFLICT DO NOTHING', [file]);
    }
  });

  console.log('[MIGRATE] All database migrations are up to date.');
}

/**
 * Bootstraps an initial SUPER_ADMIN account from environment variables if none exists yet.
 */
export async function bootstrapInitialSuperAdmin(): Promise<void> {
  if (!env.BOOTSTRAP_SUPER_ADMIN_USERNAME || !env.BOOTSTRAP_SUPER_ADMIN_PASSWORD) {
    return;
  }
  const pool = getPool();
  const existing = await pool.query(`SELECT 1 FROM users WHERE role_code = 'SUPER_ADMIN' LIMIT 1`);
  if (existing.rows.length > 0) {
    return;
  }
  const hash = await hashPassword(env.BOOTSTRAP_SUPER_ADMIN_PASSWORD);
  await pool.query(
    `INSERT INTO users (username, password_hash, role_code, display_name)
     VALUES ($1, $2, 'SUPER_ADMIN', 'Event Super Admin')
     ON CONFLICT (username) DO NOTHING`,
    [env.BOOTSTRAP_SUPER_ADMIN_USERNAME, hash]
  );
  console.log(`[BOOTSTRAP] Created initial SUPER_ADMIN '${env.BOOTSTRAP_SUPER_ADMIN_USERNAME}'.`);
}

if (require.main === module) {
  runMigrations()
    .then(() => bootstrapInitialSuperAdmin())
    .then(() => getPool().end())
    .catch((err) => {
      console.error('Migration failed:', err);
      process.exit(1);
    });
}
