import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createServer, type Server } from 'node:http';
import { Pool } from 'pg';

const databaseUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
if (!databaseUrl) throw new Error('TEST_DATABASE_URL must point to an isolated PostgreSQL test database.');

process.env.DATABASE_URL = databaseUrl;
process.env.DATABASE_SSL = 'false';
process.env.SUPABASE_URL = 'https://admin-sql-guard-test.supabase.co';
process.env.SUPABASE_ANON_KEY = 'admin-sql-guard-test-anon-key';

const tenantId = 'a3111111-3111-4111-8111-111111111115';
const ownerUid = 'b3111111-3111-4111-8111-111111111115';
const cashierUid = 'c3111111-3111-4111-8111-111111111115';
const originalNodeEnv = process.env.NODE_ENV;
const originalSqlFlag = process.env.ENABLE_ADMIN_SQL_CONSOLE;

let pool: Pool;
let server: Server;
let baseUrl: string;
let originalFetch: typeof globalThis.fetch;

before(async () => {
  pool = new Pool({ connectionString: databaseUrl, ssl: false });
  originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    if (url.hostname === 'admin-sql-guard-test.supabase.co' && url.pathname.endsWith('/auth/v1/user')) {
      const headers = new Headers(input instanceof Request ? input.headers : undefined);
      new Headers(init?.headers).forEach((value, key) => headers.set(key, value));
      const uid = headers.get('authorization') === 'Bearer admin-sql-cashier-token' ? cashierUid : ownerUid;
      const email = uid === ownerUid ? 'owner@admin-sql.test' : 'cashier@admin-sql.test';
      return new Response(JSON.stringify({ id: uid, email, user_metadata: { full_name: email } }), {
        status: 200, headers: { 'content-type': 'application/json' },
      });
    }
    return originalFetch(input, init);
  }) as typeof globalThis.fetch;

  await pool.query(
    "INSERT INTO tenants (id, name, slug, allow_negative_stock, tax_rate, enable_shifts) VALUES ($1, 'Admin SQL Guard Test', 'admin-sql-guard-test', false, '0.00', false)",
    [tenantId],
  );
  const owner = await pool.query(
    "INSERT INTO users (uid, email, full_name) VALUES ($1, 'owner@admin-sql.test', 'SQL Guard Owner') RETURNING id",
    [ownerUid],
  );
  const cashier = await pool.query(
    "INSERT INTO users (uid, email, full_name) VALUES ($1, 'cashier@admin-sql.test', 'SQL Guard Cashier') RETURNING id",
    [cashierUid],
  );
  await pool.query(
    "INSERT INTO tenant_users (tenant_id, user_id, email, display_name, role, permissions, status) VALUES ($1, $2, 'owner@admin-sql.test', 'SQL Guard Owner', 'owner', '[]'::jsonb, 'active'), ($1, $3, 'cashier@admin-sql.test', 'SQL Guard Cashier', 'cashier', '[]'::jsonb, 'active')",
    [tenantId, owner.rows[0].id, cashier.rows[0].id],
  );

  const { reportsAndAuditRouter } = await import('../routes/reportsAndAudit.ts');
  const app = express();
  app.use(express.json());
  app.use(reportsAndAuditRouter);
  server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  baseUrl = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  if (server) await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  if (pool) {
    await pool.query('DELETE FROM audit_logs WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM tenant_users WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM tenants WHERE id = $1', [tenantId]);
    await pool.query('DELETE FROM users WHERE uid = ANY($1::text[])', [[ownerUid, cashierUid]]);
    await pool.end();
  }
  if (originalFetch) globalThis.fetch = originalFetch;
  if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = originalNodeEnv;
  if (originalSqlFlag === undefined) delete process.env.ENABLE_ADMIN_SQL_CONSOLE;
  else process.env.ENABLE_ADMIN_SQL_CONSOLE = originalSqlFlag;
});

async function executeSql(token: string) {
  return fetch(`${baseUrl}/admin/sql-execute`, {
    method: 'POST',
    headers: {
      authorization: 'Bearer ' + token,
      'content-type': 'application/json',
      'x-tenant-id': tenantId,
    },
    body: JSON.stringify({ query: 'SELECT 1 AS result' }),
  });
}

test('production blocks the raw SQL console even when the feature flag is enabled', async () => {
  process.env.NODE_ENV = 'production';
  process.env.ENABLE_ADMIN_SQL_CONSOLE = 'true';
  const response = await executeSql('admin-sql-owner-token');
  assert.equal(response.status, 403);
  const body = await response.json() as { error: string };
  assert.match(body.error, /disabled/i);
});

test('non-production environments still require the explicit SQL console feature flag', async () => {
  process.env.NODE_ENV = 'test';
  delete process.env.ENABLE_ADMIN_SQL_CONSOLE;
  const response = await executeSql('admin-sql-owner-token');
  assert.equal(response.status, 403);
  const body = await response.json() as { error: string };
  assert.match(body.error, /disabled/i);
});

test('a non-owner cannot execute raw SQL even when the non-production feature flag is enabled', async () => {
  process.env.NODE_ENV = 'test';
  process.env.ENABLE_ADMIN_SQL_CONSOLE = 'true';
  const response = await executeSql('admin-sql-cashier-token');
  assert.equal(response.status, 403);
  const body = await response.json() as { error: string };
  assert.match(body.error, /business owners/i);
});
