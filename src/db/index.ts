import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool, type PoolConfig } from 'pg';
import * as schema from './schema.ts';

declare global {
  var _postgresPool: Pool | undefined;
}

function buildPoolConfig(): PoolConfig {
  const rawConnectionString = (process.env.DATABASE_URL || process.env.SUPABASE_DB_URL || '').trim();
  const isServerless = Boolean(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME);

  if (rawConnectionString) {
    let connectionString = rawConnectionString;
    let explicitVerify = process.env.DB_SSL_REJECT_UNAUTHORIZED === 'true';
    let isLocalHost =
      rawConnectionString.includes('localhost') ||
      rawConnectionString.includes('127.0.0.1') ||
      rawConnectionString.includes('sslmode=disable');

    try {
      const parsed = new URL(rawConnectionString);
      const sslMode = parsed.searchParams.get('sslmode');
      isLocalHost =
        parsed.hostname === 'localhost' ||
        parsed.hostname === '127.0.0.1' ||
        sslMode === 'disable';
      if (sslMode === 'verify-full' || sslMode === 'verify-ca') {
        explicitVerify = true;
      } else if (sslMode && !explicitVerify) {
        parsed.searchParams.delete('sslmode');
        connectionString = parsed.toString();
      }
    } catch {
      // Keep raw connection string if URL parsing fails
    }

    const useSsl =
      process.env.DATABASE_SSL === 'true' ||
      (!isLocalHost && process.env.DATABASE_SSL !== 'false');

    return {
      connectionString,
      ssl: useSsl ? { rejectUnauthorized: explicitVerify } : undefined,
      max: isServerless ? 5 : 10,
      idleTimeoutMillis: 20000,
      connectionTimeoutMillis: 15000,
    };
  }

  return {
    host: process.env.SQL_HOST,
    user: process.env.SQL_USER,
    password: process.env.SQL_PASSWORD,
    database: process.env.SQL_DB_NAME,
    ssl:
      process.env.DATABASE_SSL === 'true'
        ? { rejectUnauthorized: process.env.DB_SSL_REJECT_UNAUTHORIZED === 'true' }
        : undefined,
    max: isServerless ? 5 : 10,
    idleTimeoutMillis: 20000,
    connectionTimeoutMillis: 15000,
  };
}

export const createPool = () => {
  if (!global._postgresPool) {
    global._postgresPool = new Pool(buildPoolConfig());

    global._postgresPool.on('error', (err) => {
      console.error('Unexpected error on idle SQL pool client:', err);
    });
  }
  return global._postgresPool;
};

function createMockDb(): NodePgDatabase<typeof schema> {
  const createChain = (result: unknown = []) => {
    const promise = Promise.resolve(result);
    const handler: ProxyHandler<Record<string, unknown>> = {
      get(_target, prop) {
        if (prop === 'then') return promise.then.bind(promise);
        if (prop === 'catch') return promise.catch.bind(promise);
        if (prop === 'finally') return promise.finally.bind(promise);
        return () => new Proxy({}, handler);
      },
    };
    return new Proxy({}, handler);
  };

  const noOpQuery = {
    findMany: async () => [],
    findFirst: async () => null,
    findUnique: async () => null,
  };

  const mockDb: Record<string, unknown> = {
    select: () => createChain([]),
    selectDistinct: () => createChain([]),
    insert: () => createChain([]),
    update: () => createChain([]),
    delete: () => createChain([]),
    execute: async () => ({ rows: [] }),
    transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(mockDb),
    query: new Proxy({}, { get: () => noOpQuery }),
  };

  return new Proxy(mockDb, {
    get(target, prop) {
      if (prop in target) return target[prop as string];
      return () => createChain([]);
    },
  }) as unknown as NodePgDatabase<typeof schema>;
}

const hasDbConfig = Boolean(
  (process.env.DATABASE_URL || process.env.SUPABASE_DB_URL || '').trim() ||
    process.env.SQL_HOST?.trim()
);

let db: NodePgDatabase<typeof schema>;
if (hasDbConfig) {
  try {
    const pool = createPool();
    db = drizzle(pool, { schema });
  } catch (err) {
    console.warn('[AI Studio] Database connection failed — using mock:', err);
    db = createMockDb();
  }
} else {
  console.warn('[AI Studio] Database not connected — using mock');
  db = createMockDb();
}

export { db };
