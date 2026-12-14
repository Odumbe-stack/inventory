import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createServer, type Server } from 'node:http';
import { Pool } from 'pg';
import { ensureSchemaUpgrades } from '../../db/index.ts';

const databaseUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
if (!databaseUrl) throw new Error('TEST_DATABASE_URL must point to an isolated PostgreSQL test database.');

process.env.DATABASE_URL = databaseUrl;
process.env.DATABASE_SSL = 'false';
process.env.SUPABASE_URL = 'https://branch-access-test.supabase.co';
process.env.SUPABASE_ANON_KEY = 'branch-access-test-anon-key';

const tenantId = 'a2111111-2111-4111-8111-111111111111';
const assignedBranchId = 'b2111111-2111-4111-8111-111111111111';
const unassignedBranchId = 'b2111111-2111-4111-8111-111111111112';
const staffUid = 'c2111111-2111-4111-8111-111111111111';
const staffToken = 'branch-access-staff-token';
const assignedIntentId = 'ws_CO_BRANCH_ALLOWED_001';
const unassignedIntentId = 'ws_CO_BRANCH_DENIED_001';

let pool: Pool;
let server: Server;
let baseUrl: string;
let originalFetch: typeof globalThis.fetch;

before(async () => {
  pool = new Pool({ connectionString: databaseUrl, ssl: false });
  originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    if (url.hostname === 'branch-access-test.supabase.co' && url.pathname.endsWith('/auth/v1/user')) {
      const headers = new Headers(input instanceof Request ? input.headers : undefined);
      new Headers(init?.headers).forEach((value, key) => headers.set(key, value));
      if (headers.get('authorization') === 'Bearer ' + staffToken) {
        return new Response(JSON.stringify({
          id: staffUid,
          email: 'cashier@branch-access.test',
          user_metadata: { full_name: 'Branch Access Test Cashier' },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
    }
    return originalFetch(input, init);
  }) as typeof globalThis.fetch;

  await pool.query(
    "INSERT INTO tenants (id, name, slug, allow_negative_stock, tax_rate, enable_shifts) VALUES ($1, 'Branch Access Test', 'branch-access-test', false, '0.00', false)",
    [tenantId],
  );
  await pool.query(
    "INSERT INTO branches (id, tenant_id, name, code) VALUES ($1, $2, 'Assigned Branch', 'BAT1'), ($3, $2, 'Unassigned Branch', 'BAT2')",
    [assignedBranchId, tenantId, unassignedBranchId],
  );
  const staff = await pool.query(
    "INSERT INTO users (uid, email, full_name) VALUES ($1, 'cashier@branch-access.test', 'Branch Access Test Cashier') RETURNING id",
    [staffUid],
  );
  const membership = await pool.query(
    `INSERT INTO tenant_users
      (tenant_id, user_id, email, display_name, role, permissions, permissions_initialized, branch_assignments_initialized, status)
     VALUES ($1, $2, 'cashier@branch-access.test', 'Branch Access Test Cashier', 'cashier', '["pos:sell"]'::jsonb, true, true, 'active')
     RETURNING id`,
    [tenantId, staff.rows[0].id],
  );
  await ensureSchemaUpgrades();
  await pool.query(
    'INSERT INTO tenant_user_branches (tenant_id, tenant_user_id, branch_id) VALUES ($1, $2, $3)',
    [tenantId, membership.rows[0].id, assignedBranchId],
  );
  await pool.query(
    `INSERT INTO mpesa_payment_intents
      (tenant_id, branch_id, phone_number, amount, account_reference, checkout_request_id, status)
     VALUES
      ($1, $2, '254712345678', '75.00', 'HIMS-BRANCH-ALLOWED', $3, 'pending'),
      ($1, $4, '254712345678', '75.00', 'HIMS-BRANCH-DENIED', $5, 'pending')`,
    [tenantId, assignedBranchId, assignedIntentId, unassignedBranchId, unassignedIntentId],
  );

  const { posAndSalesRouter } = await import('../routes/posAndSales.ts');
  const { mpesaRouter } = await import('../routes/mpesa.ts');
  const app = express();
  app.use(express.json());
  app.use(posAndSalesRouter);
  app.use(mpesaRouter);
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
    await pool.query('DELETE FROM mpesa_payment_intents WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM tenant_user_branches WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM tenant_users WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM branches WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM tenants WHERE id = $1', [tenantId]);
    await pool.query('DELETE FROM users WHERE uid = $1', [staffUid]);
    await pool.end();
  }
  if (originalFetch) globalThis.fetch = originalFetch;
});

const authHeaders = {
  authorization: 'Bearer ' + staffToken,
  'content-type': 'application/json',
  'x-tenant-id': tenantId,
};

test('cashier can read an M-Pesa intent only in an assigned branch', async () => {
  const allowed = await fetch(`${baseUrl}/mpesa/intents/${assignedIntentId}`, { headers: authHeaders });
  assert.equal(allowed.status, 200);
  const allowedBody = await allowed.json() as { data: { checkout_request_id: string } };
  assert.equal(allowedBody.data.checkout_request_id, assignedIntentId);

  const denied = await fetch(`${baseUrl}/mpesa/intents/${unassignedIntentId}`, { headers: authHeaders });
  assert.equal(denied.status, 404);
  const deniedBody = await denied.json() as { error: string };
  assert.match(deniedBody.error, /not found/i);
});

test('cashier cannot create a POS sale in an unassigned branch', async () => {
  const response = await fetch(`${baseUrl}/sales`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({
      branchId: unassignedBranchId,
      items: [{ productId: 'd2111111-2111-4111-8111-111111111111', unitId: 'e2111111-2111-4111-8111-111111111111', quantity: '1' }],
      payments: [{ method: 'cash', amount: '100.00' }],
    }),
  });
  assert.equal(response.status, 403);
  const body = await response.json() as { error: string };
  assert.match(body.error, /not assigned to this branch/i);

  const sales = await pool.query('SELECT COUNT(*)::int AS count FROM sales WHERE tenant_id = $1', [tenantId]);
  assert.equal(sales.rows[0].count, 0);
});
