// Match libuv threadpool to multi-core Argon2id / sharp concurrency before loading native bindings
if (!process.env.UV_THREADPOOL_SIZE) {
  process.env.UV_THREADPOOL_SIZE = '8';
}

import { createApp } from './app';
import { env } from './config/env';
import { bootstrapInitialSuperAdmin, runMigrations } from './db/migrate';
import { getPool } from './db/pool';
import { startRound3DeadlineSweeper } from './services/round3BureauService';
import { startRound1SlotSweeper } from './services/round1OverhaulService';
import { autoFinalizeExpiredRound5Runs } from './services/round5OverhaulService';
import { ensureDefaultRound1CuratedScene } from './routes/adminRoutes';
import { ensureDefaultRound3DossierArchive } from './services/round3Service';

async function start() {
  if (env.AUTO_MIGRATE === 'true') {
    await runMigrations();
    await bootstrapInitialSuperAdmin();
    await ensureDefaultRound1CuratedScene().catch(() => {});
    await ensureDefaultRound3DossierArchive().catch(() => {});
  }

  const app = createApp();
  startRound1SlotSweeper();
  startRound3DeadlineSweeper();
  setInterval(() => {
    void autoFinalizeExpiredRound5Runs('DEADLINE_T0_REACHED').catch(() => {});
  }, 5000).unref();

  const server = app.listen(env.PORT, '0.0.0.0', 2048, () => {
    console.log(`Operation Doomsday backend listening on http://0.0.0.0:${env.PORT} (${env.NODE_ENV})`);
  });

  // Keep upstream connections open longer than Caddy's idle timeout to avoid 502 resets
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;
  server.requestTimeout = 30_000;

  async function shutdown(signal: string) {
    console.log(`[${signal}] Shutting down gracefully...`);
    server.close(async () => {
      await getPool().end().catch(() => {});
      process.exit(0);
    });
  }

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

start().catch((err) => {
  console.error('FATAL: Failed to start server:', err);
  process.exit(1);
});
