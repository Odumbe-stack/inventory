import 'dotenv/config';

import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool, type PoolConfig } from 'pg';
import * as schema from './schema.ts';

declare global {
  // Reuse the PostgreSQL pool across hot reloads and serverless invocations.
  // eslint-disable-next-line no-var
  var _postgresPool: Pool | undefined;
  // eslint-disable-next-line no-var
  var _schemaUpgradesDone: boolean | undefined;
  // eslint-disable-next-line no-var
  var _schemaUpgradesPromise: Promise<void> | undefined;
}

const isServerless = Boolean(
  process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME
);

function getBooleanEnv(name: string, defaultValue: boolean): boolean {
  const value = process.env[name]?.trim().toLowerCase();

  if (value === undefined || value === '') return defaultValue;
  if (value === 'true') return true;
  if (value === 'false') return false;

  throw new Error(
    `[Database] Invalid ${name} value. Use "true" or "false".`
  );
}

function buildPoolConfig(): PoolConfig {
  const connectionString = (
    process.env.DATABASE_URL ||
    process.env.SUPABASE_DB_URL ||
    ''
  ).trim();

  const poolOptions = {
    max: isServerless ? 5 : 10,
    idleTimeoutMillis: 20_000,
    connectionTimeoutMillis: 15_000,
  };

  // Preferred configuration: PostgreSQL connection URL.
  if (connectionString) {
    let parsedUrl: URL;

    try {
      parsedUrl = new URL(connectionString);
    } catch {
      throw new Error(
        '[Database] DATABASE_URL or SUPABASE_DB_URL is not a valid URL.'
      );
    }

    if (
      parsedUrl.protocol !== 'postgres:' &&
      parsedUrl.protocol !== 'postgresql:'
    ) {
      throw new Error(
        '[Database] The database URL must use postgres:// or postgresql://.'
      );
    }

    if (!parsedUrl.hostname) {
      throw new Error(
        '[Database] The database URL must contain a hostname.'
      );
    }

    const sslMode = parsedUrl.searchParams.get('sslmode')?.toLowerCase();
    const isLocalHost =
      parsedUrl.hostname === 'localhost' ||
      parsedUrl.hostname === '127.0.0.1' ||
      parsedUrl.hostname === '::1';

    const explicitSsl = getBooleanEnv('DATABASE_SSL', false);
    const useSsl =
      sslMode === 'disable'
        ? false
        : explicitSsl ||
          (process.env.DATABASE_SSL !== 'false' && !isLocalHost);

    const rejectUnauthorized = getBooleanEnv(
      'DB_SSL_REJECT_UNAUTHORIZED',
      true
    );

    // pg's connection-string parser can override an explicitly supplied SSL
    // configuration when sslmode is present. Read it above, then remove it.
    if (sslMode) {
      parsedUrl.searchParams.delete('sslmode');
    }

    return {
      connectionString: parsedUrl.toString(),
      ssl: useSsl ? { rejectUnauthorized } : undefined,
      ...poolOptions,
    };
  }

  // Alternative configuration: individual SQL environment variables.
  const host = process.env.SQL_HOST?.trim();
  const user = process.env.SQL_USER?.trim();
  const password = process.env.SQL_PASSWORD;
  const database = process.env.SQL_DB_NAME?.trim();
  const rawPort = process.env.SQL_PORT?.trim();

  const missingVariables: string[] = [];
  if (!host) missingVariables.push('SQL_HOST');
  if (!user) missingVariables.push('SQL_USER');
  if (password === undefined) missingVariables.push('SQL_PASSWORD');
  if (!database) missingVariables.push('SQL_DB_NAME');

  if (missingVariables.length > 0) {
    throw new Error(
      `[Database] Missing database configuration: ${missingVariables.join(
        ', '
      )}. Set DATABASE_URL, SUPABASE_DB_URL, or all required SQL variables.`
    );
  }

  let port: number | undefined;

  if (rawPort) {
    port = Number(rawPort);

    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error(
        '[Database] SQL_PORT must be a valid port between 1 and 65535.'
      );
    }
  }

  const isLocalHost =
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1';

  const useSsl =
    process.env.DATABASE_SSL === 'true' ||
    (process.env.DATABASE_SSL !== 'false' && !isLocalHost);

  const rejectUnauthorized = getBooleanEnv(
    'DB_SSL_REJECT_UNAUTHORIZED',
    true
  );

  return {
    host,
    user,
    password,
    database,
    port,
    ssl: useSsl ? { rejectUnauthorized } : undefined,
    ...poolOptions,
  };
}

export function createPool(): Pool {
  if (!global._postgresPool) {
    const pool = new Pool(buildPoolConfig());

    pool.on('error', (error) => {
      console.error(
        '[Database] Unexpected error from an idle PostgreSQL connection:',
        error.message
      );
    });

    global._postgresPool = pool;
  }

  return global._postgresPool;
}

/**
 * Verifies that PostgreSQL is reachable.
 * Useful for health checks and deployment diagnostics.
 */
export async function checkDatabaseConnection(): Promise<void> {
  const pool = createPool();
  const client = await pool.connect();

  try {
    await client.query('SELECT 1');
  } finally {
    client.release();
  }
}

export async function ensureSchemaUpgrades(): Promise<void> {
  if (global._schemaUpgradesDone) return;
  if (!global._schemaUpgradesPromise) {
    global._schemaUpgradesPromise = (async () => {
      const pool = createPool();
      await pool.query(
        'ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "allow_decimal_quantity" boolean DEFAULT true NOT NULL;'
      );
      global._schemaUpgradesDone = true;
    })().catch((err) => {
      global._schemaUpgradesPromise = undefined;
      throw err;
    });
  }
  await global._schemaUpgradesPromise;
}

// Fail immediately if database configuration is missing or invalid.
// There is deliberately no mock-database fallback.
const pool = createPool();

export const db: NodePgDatabase<typeof schema> = drizzle(pool, {
  schema,
});
