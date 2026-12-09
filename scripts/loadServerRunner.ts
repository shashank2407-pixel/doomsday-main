import path from 'path';
import dotenv from '../backend/node_modules/dotenv';

async function bootstrap() {
  if (!process.env.UV_THREADPOOL_SIZE) {
    process.env.UV_THREADPOOL_SIZE = '8';
  }
  const PROJECT_ROOT = path.resolve(__dirname, '..');
  dotenv.config({ path: path.join(PROJECT_ROOT, '.env') });

  // Override BEFORE dynamically importing backend modules so env & pool bind to staging_load
  process.env.PORT = process.env.LOAD_SERVER_PORT || '4100';
  process.env.UPLOAD_ROOT = process.env.LOAD_UPLOAD_ROOT || '/tmp/doomsday_load_uploads';
  process.env.TEXT_AI_PRIMARY = 'simulation';
  process.env.TEXT_AI_FALLBACK = 'simulation';
  process.env.IMAGE_AI_PROVIDER = 'manual';

  const baseUrl = process.env.DATABASE_URL || 'postgresql://doomsday_app:dev@127.0.0.1:5432/operation_doomsday';
  const sep = baseUrl.includes('?') ? '&' : '?';
  process.env.DATABASE_URL = `${baseUrl}${sep}options=-c%20search_path%3Dstaging_load`;

  const { createApp } = await import('../backend/src/app');
  const { env } = await import('../backend/src/config/env');
  const { getPool } = await import('../backend/src/db/pool');

  const app = createApp();

  app.get('/api/v1/_load_metrics', async (_req, res) => {
    const mem = process.memoryUsage();
    const cpu = process.cpuUsage();
    res.json({
      rssMb: Math.round((mem.rss / 1024 / 1024) * 10) / 10,
      heapUsedMb: Math.round((mem.heapUsed / 1024 / 1024) * 10) / 10,
      cpuUserMs: Math.round(cpu.user / 1000),
      cpuSystemMs: Math.round(cpu.system / 1000),
      poolTotal: getPool().totalCount,
      poolIdle: getPool().idleCount,
      poolWaiting: getPool().waitingCount,
    });
  });

  const server = app.listen(env.PORT, '127.0.0.1', 2048, () => {
    console.log(`LOAD_SERVER_READY port=${env.PORT}`);
  });

  if (process.env.ENABLE_KEEPALIVE_FIX === '1') {
    server.keepAliveTimeout = 65_000;
    server.headersTimeout = 66_000;
    server.requestTimeout = 30_000;
  }

  async function shutdown() {
    server.close(async () => {
      await getPool().end().catch(() => {});
      process.exit(0);
    });
  }

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

void bootstrap();
