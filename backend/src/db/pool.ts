import { Pool, PoolClient, QueryResult, QueryResultRow } from 'pg';
import { env } from '../config/env';

export interface DbQueryable {
  query<R extends QueryResultRow = any>(text: string, params?: any[]): Promise<QueryResult<R>>;
}

let activePool: Pool | null = null;
let customExecutor: {
  query: <R extends QueryResultRow = any>(text: string, params?: any[]) => Promise<QueryResult<R>>;
  withTransaction: <T>(fn: (client: PoolClient) => Promise<T>) => Promise<T>;
} | null = null;

export function getPool(): Pool {
  if (!activePool) {
    const ssl =
      env.DATABASE_SSL === 'true'
        ? { rejectUnauthorized: true }
        : env.DATABASE_SSL === 'no-verify'
          ? { rejectUnauthorized: false }
          : undefined;
    activePool = new Pool({
      connectionString: env.DATABASE_URL,
      ssl,
      max: Number(process.env.DB_POOL_MAX || 45),
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
      statement_timeout: 8_000,
    });
    activePool.on('error', (err) => {
      console.error('[DB POOL ERROR]', err.message);
    });
  }
  return activePool;
}

/**
 * Allows integration/security test suites to inject an isolated in-memory PGlite DB adapter
 * without altering any application SQL or transaction semantics.
 */
export function setTestDbExecutor(executor: typeof customExecutor) {
  customExecutor = executor;
}

export const pool: DbQueryable = {
  query<R extends QueryResultRow = any>(text: string, params?: any[]): Promise<QueryResult<R>> {
    if (customExecutor) {
      return customExecutor.query<R>(text, params);
    }
    return getPool().query<R>(text, params);
  },
};

export async function withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  if (customExecutor) {
    return customExecutor.withTransaction(fn);
  }
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
