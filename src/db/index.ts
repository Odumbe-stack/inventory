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


async function isSchemaReadyForRuntime(client: import('pg').PoolClient): Promise<boolean> {
  const result = await client.query<{ ready: boolean }>(`
    SELECT
      to_regclass('public.products') IS NOT NULL
      AND EXISTS (
        SELECT 1 FROM pg_attribute
        WHERE attrelid = to_regclass('public.products')
          AND attname = 'allow_decimal_quantity'
          AND NOT attisdropped
      )
      AND to_regclass('public.tenant_users') IS NOT NULL
      AND EXISTS (
        SELECT 1 FROM pg_attribute
        WHERE attrelid = to_regclass('public.tenant_users')
          AND attname = 'branch_assignments_initialized'
          AND NOT attisdropped
      )
      AND EXISTS (
        SELECT 1 FROM pg_attribute
        WHERE attrelid = to_regclass('public.tenant_users')
          AND attname = 'permissions_initialized'
          AND NOT attisdropped
      )
      AND to_regclass('public.branches') IS NOT NULL
      AND to_regclass('public.tenant_user_branches') IS NOT NULL
      AND to_regclass('public.mpesa_payment_intents') IS NOT NULL
      AND EXISTS (
        SELECT 1 FROM pg_attribute
        WHERE attrelid = to_regclass('public.mpesa_payment_intents')
          AND attname = 'callback_token_hash'
          AND NOT attisdropped
      )
      AND to_regclass('public.mpesa_tenant_configs') IS NOT NULL
      AND to_regclass('public.mpesa_incoming_transactions') IS NOT NULL
      AND to_regclass('public.branches_id_tenant_uidx') IS NOT NULL
      AND to_regclass('public.tenant_users_id_tenant_uidx') IS NOT NULL
      AND to_regclass('public.tenant_user_branches_tenant_membership_idx') IS NOT NULL
      AND to_regclass('public.tenant_user_branches_tenant_branch_idx') IS NOT NULL
      AND to_regclass('public.mpesa_intents_tenant_created_idx') IS NOT NULL
      AND to_regclass('public.mpesa_intents_status_idx') IS NOT NULL
      AND to_regclass('public.mpesa_intents_sale_id_unique_idx') IS NOT NULL
      AND to_regclass('public.mpesa_incoming_tenant_status_time_idx') IS NOT NULL
      AND to_regclass('public.mpesa_incoming_tenant_branch_idx') IS NOT NULL
      AND to_regclass('public.mpesa_incoming_account_reference_idx') IS NOT NULL
      AS ready
  `);
  return result.rows[0]?.ready === true;
}

export async function ensureSchemaUpgrades(): Promise<void> {
  if (global._schemaUpgradesDone) return;
  if (!global._schemaUpgradesPromise) {
    global._schemaUpgradesPromise = (async () => {
      const pool = createPool();
      const client = await pool.connect();
      const schemaUpgradeLock = 731946205;
      try {
        // Serverless instances are short-lived. Most requests arrive after the
        // schema has already been upgraded, so check PostgreSQL's catalog first
        // and avoid taking a DDL advisory lock on every cold start.
        if (await isSchemaReadyForRuntime(client)) {
          global._schemaUpgradesDone = true;
          return;
        }

        await client.query('SELECT pg_advisory_lock($1)', [schemaUpgradeLock]);

        // Another serverless instance may have completed the upgrade while this
        // instance waited for the advisory lock.
        if (await isSchemaReadyForRuntime(client)) {
          global._schemaUpgradesDone = true;
          return;
        }
        await client.query(
        'ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "allow_decimal_quantity" boolean DEFAULT true NOT NULL;'
      );
      // Multi-branch staff access. Existing staff inherit their default branch
      // (or the tenant's first active branch) exactly once; owners/managers
      // remain tenant-wide and do not need explicit assignments.
      await client.query(`
        ALTER TABLE tenant_users
          ADD COLUMN IF NOT EXISTS branch_assignments_initialized boolean NOT NULL DEFAULT false;
        ALTER TABLE tenant_users
          ADD COLUMN IF NOT EXISTS permissions_initialized boolean NOT NULL DEFAULT false;

        CREATE UNIQUE INDEX IF NOT EXISTS branches_id_tenant_uidx
          ON branches(id, tenant_id);
        CREATE UNIQUE INDEX IF NOT EXISTS tenant_users_id_tenant_uidx
          ON tenant_users(id, tenant_id);

        CREATE TABLE IF NOT EXISTS tenant_user_branches (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
          tenant_user_id uuid NOT NULL,
          branch_id uuid NOT NULL,
          created_at timestamptz NOT NULL DEFAULT now(),
          CONSTRAINT tenant_user_branches_membership_tenant_fk
            FOREIGN KEY (tenant_user_id, tenant_id)
            REFERENCES tenant_users(id, tenant_id) ON DELETE CASCADE,
          CONSTRAINT tenant_user_branches_branch_tenant_fk
            FOREIGN KEY (branch_id, tenant_id)
            REFERENCES branches(id, tenant_id) ON DELETE CASCADE,
          CONSTRAINT tenant_user_branches_membership_branch_unique
            UNIQUE (tenant_user_id, branch_id)
        );
        CREATE INDEX IF NOT EXISTS tenant_user_branches_tenant_membership_idx
          ON tenant_user_branches(tenant_id, tenant_user_id);
        CREATE INDEX IF NOT EXISTS tenant_user_branches_tenant_branch_idx
          ON tenant_user_branches(tenant_id, branch_id);

        INSERT INTO tenant_user_branches (tenant_id, tenant_user_id, branch_id)
        SELECT tu.tenant_id, tu.id, COALESCE(
          (SELECT b.id FROM branches b
           WHERE b.id = tu.default_branch_id
             AND b.tenant_id = tu.tenant_id AND b.is_active = true),
          (SELECT b.id FROM branches b
           WHERE b.tenant_id = tu.tenant_id AND b.is_active = true
           ORDER BY b.created_at, b.id LIMIT 1)
        )
        FROM tenant_users tu
        WHERE tu.branch_assignments_initialized = false
          AND tu.role NOT IN ('owner', 'manager')
          AND COALESCE(
            (SELECT b.id FROM branches b
             WHERE b.id = tu.default_branch_id
               AND b.tenant_id = tu.tenant_id AND b.is_active = true),
            (SELECT b.id FROM branches b
             WHERE b.tenant_id = tu.tenant_id AND b.is_active = true
             ORDER BY b.created_at, b.id LIMIT 1)
          ) IS NOT NULL
        ON CONFLICT (tenant_user_id, branch_id) DO NOTHING;

        UPDATE tenant_users
        SET branch_assignments_initialized = true
        WHERE branch_assignments_initialized = false;

        -- One-time permission migration: preserve explicit non-empty lists;
        -- initialize legacy empty lists from their role defaults, then mark
        -- the result as an explicit allow-list so later revocations persist.
        UPDATE tenant_users tu
        SET permissions = (
          SELECT jsonb_agg(permission)
          FROM (
            SELECT jsonb_array_elements_text(
              CASE
                WHEN jsonb_typeof(tu.permissions) = 'array'
                  AND jsonb_array_length(tu.permissions) > 0
                  THEN tu.permissions
                ELSE CASE tu.role
                  WHEN 'manager' THEN '["pos:sell","pos:discount","pos:reprint","returns:process","shifts:manage","inventory:view","inventory:adjust","inventory:transfer","products:manage","purchasing:manage","purchasing:receive","customers:manage","customers:credit","expenses:manage","reports:view","reports:financial","admin:users","admin:audit"]'::jsonb
                  WHEN 'cashier' THEN '["pos:sell","pos:reprint","shifts:manage","inventory:view","customers:manage"]'::jsonb
                  WHEN 'storekeeper' THEN '["inventory:view","inventory:adjust","inventory:transfer","products:manage","purchasing:receive","reports:view"]'::jsonb
                  WHEN 'procurement' THEN '["inventory:view","products:manage","purchasing:manage","purchasing:receive","reports:view"]'::jsonb
                  WHEN 'accountant' THEN '["inventory:view","customers:manage","customers:credit","expenses:manage","reports:view","reports:financial","admin:audit"]'::jsonb
                  ELSE '[]'::jsonb
                END
              END
            ) AS permission
            UNION SELECT 'sales:view'
            UNION SELECT 'returns:view'
          ) AS effective_permissions
        )
        WHERE tu.permissions_initialized = false
          AND jsonb_typeof(tu.permissions) = 'array';

        UPDATE tenant_users
        SET permissions_initialized = true
        WHERE permissions_initialized = false;

      `);
      await client.query(`
        CREATE TABLE IF NOT EXISTS mpesa_payment_intents (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
          branch_id uuid NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
          created_by integer REFERENCES users(id) ON DELETE SET NULL,
          phone_number text NOT NULL,
          amount numeric(18,2) NOT NULL CHECK (amount > 0),
          account_reference text NOT NULL,
          checkout_request_id text UNIQUE,
          merchant_request_id text,
          result_code integer,
          result_description text,
          mpesa_receipt_number text,
          transaction_date text,
          callback_payload jsonb,
          checkout_payload jsonb,
          sale_id uuid REFERENCES sales(id) ON DELETE SET NULL,
          status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','callback_received','succeeded','failed','expired')),
          callback_token_hash text,
          created_at timestamptz NOT NULL DEFAULT now(),
          updated_at timestamptz NOT NULL DEFAULT now()
        );
        CREATE INDEX IF NOT EXISTS mpesa_intents_tenant_created_idx ON mpesa_payment_intents(tenant_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS mpesa_intents_status_idx ON mpesa_payment_intents(status, created_at);
        CREATE UNIQUE INDEX IF NOT EXISTS mpesa_intents_sale_id_unique_idx ON mpesa_payment_intents(sale_id) WHERE sale_id IS NOT NULL;
        ALTER TABLE mpesa_payment_intents ADD COLUMN IF NOT EXISTS callback_token_hash text;

        CREATE TABLE IF NOT EXISTS mpesa_tenant_configs (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          tenant_id uuid NOT NULL UNIQUE REFERENCES tenants(id) ON DELETE RESTRICT,
          business_shortcode text NOT NULL UNIQUE,
          account_type text NOT NULL DEFAULT 'paybill' CHECK (account_type IN ('paybill','till')),
          environment text NOT NULL DEFAULT 'production' CHECK (environment IN ('sandbox','production')),
          consumer_key_encrypted text NOT NULL,
          consumer_secret_encrypted text NOT NULL,
          passkey_encrypted text,
          transaction_type text NOT NULL DEFAULT 'CustomerPayBillOnline',
          c2b_registered_at timestamptz,
          c2b_registration_status text NOT NULL DEFAULT 'not_registered'
            CHECK (c2b_registration_status IN ('not_registered','pending','registered','failed')),
          is_active boolean NOT NULL DEFAULT false,
          created_at timestamptz NOT NULL DEFAULT now(),
          updated_at timestamptz NOT NULL DEFAULT now()
        );

        CREATE TABLE IF NOT EXISTS mpesa_incoming_transactions (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
          branch_id uuid REFERENCES branches(id) ON DELETE RESTRICT,
          source text NOT NULL CHECK (source IN ('c2b_paybill','c2b_till')),
          receipt_number text NOT NULL,
          business_shortcode text NOT NULL,
          amount numeric(18,2) NOT NULL CHECK (amount > 0),
          phone_number text,
          account_reference text,
          transaction_time timestamptz,
          raw_payload jsonb NOT NULL,
          status text NOT NULL DEFAULT 'available'
            CHECK (status IN ('available','reserved','used','reversed','review')),
          reserved_by integer REFERENCES users(id) ON DELETE SET NULL,
          reserved_at timestamptz,
          sale_id uuid REFERENCES sales(id) ON DELETE SET NULL,
          allocation_key text,
          created_at timestamptz NOT NULL DEFAULT now(),
          updated_at timestamptz NOT NULL DEFAULT now(),
          CONSTRAINT mpesa_incoming_receipt_unique UNIQUE (receipt_number)
        );
        CREATE INDEX IF NOT EXISTS mpesa_incoming_tenant_status_time_idx ON mpesa_incoming_transactions(tenant_id, status, transaction_time DESC);
        CREATE INDEX IF NOT EXISTS mpesa_incoming_tenant_branch_idx ON mpesa_incoming_transactions(tenant_id, branch_id, transaction_time DESC);
        CREATE INDEX IF NOT EXISTS mpesa_incoming_account_reference_idx ON mpesa_incoming_transactions(tenant_id, account_reference);
      `);
      global._schemaUpgradesDone = true;
      } finally {
        try {
          await client.query('SELECT pg_advisory_unlock($1)', [schemaUpgradeLock]);
        } finally {
          client.release();
        }
      }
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
