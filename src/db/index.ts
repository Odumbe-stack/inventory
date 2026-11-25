import { drizzle } from 'drizzle-orm/node-postgres';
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

const pool = createPool();
export const db = drizzle(pool, { schema });
