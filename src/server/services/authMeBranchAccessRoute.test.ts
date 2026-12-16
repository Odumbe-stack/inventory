import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createServer, type Server } from 'node:http';
import { Pool } from 'pg';

const databaseUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error('TEST_DATABASE_URL must point to an isolated PostgreSQL test database.');
}

process.env.DATABASE_URL = databaseUrl;
process.env.DATABASE_SSL = 'false';
process.env.SUPABASE_URL = 'https://auth-me-branch-test.supabase.co';
process.env.SUPABASE_ANON_KEY = 'auth-me-branch-test-anon-key';

const tenantId = 'a3111111-2111-4111-8111-111111111111';
const assignedBranchId = 'b3111111-2111-4111-8111-111111111111';
const unassignedBranchId = 'b3111111-2111-4111-8111-111111111112';
const unassignedSaleId = 'd3111111-2111-4111-8111-111111111111';
const userUid = 'c3111111-2111-4111-8111-111111111111';
const accessToken = 'auth-me-branch-test-token';

let pool: Pool;
let server: Server;
let baseUrl: string;
let originalFetch: typeof globalThis.fetch;

before(async () => {
  pool = new Pool({ connectionString: databaseUrl, ssl: false });
  originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    if (url.hostname === 'auth-me-branch-test.supabase.co' && url.pathname.endsWith('/auth/v1/user')) {
      const headers = new Headers(input instanceof Request ? input.headers : undefined);
      new Headers(init?.headers).forEach((value, key) => headers.set(key, value));
      if (headers.get('authorization') === 'Bearer ' + accessToken) {
        return new Response(JSON.stringify({
          id: userUid,
          email: 'cashier@auth-me-branch.test',
          user_metadata: { full_name: 'Branch Visibility Cashier' },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
    }
    return originalFetch(input, init);
  }) as typeof globalThis.fetch;

  await pool.query(
    "INSERT INTO tenants (id, name, slug, status) VALUES ($1, 'Auth Me Branch Test', 'auth-me-branch-test', 'active')",
    [tenantId],
  );
  await pool.query(
    "INSERT INTO branches (id, tenant_id, name, code) VALUES ($1, $3, 'Assigned Branch', 'AMB1'), ($2, $3, 'Unassigned Branch', 'AMB2')",
    [assignedBranchId, unassignedBranchId, tenantId],
  );
  const user = await pool.query(
    "INSERT INTO users (uid, email, full_name) VALUES ($1, 'cashier@auth-me-branch.test', 'Branch Visibility Cashier') RETURNING id",
    [userUid],
  );
  const membership = await pool.query(
    `INSERT INTO tenant_users
      (tenant_id, user_id, email, display_name, role, permissions, permissions_initialized, branch_assignments_initialized, status)
     VALUES ($1, $2, 'cashier@auth-me-branch.test', 'Branch Visibility Cashier', 'cashier', '["returns:process"]'::jsonb, true, true, 'active')
     RETURNING id`,
    [tenantId, user.rows[0].id],
  );
  await pool.query(
    'INSERT INTO tenant_user_branches (tenant_id, tenant_user_id, branch_id) VALUES ($1, $2, $3)',
    [tenantId, membership.rows[0].id, assignedBranchId],
  );
  await pool.query(
    `INSERT INTO cashier_shifts
      (tenant_id, branch_id, cashier_user_id, status, opening_float, paid_outs_total, expected_cash)
     VALUES
      ($1, $2, $4, 'open', '100.00', '0.00', '100.00'),
      ($1, $3, $4, 'open', '0.00', '900.00', '0.00')`,
    [tenantId, assignedBranchId, unassignedBranchId, user.rows[0].id],
  );
  await pool.query(
    `INSERT INTO sales
      (id, tenant_id, branch_id, cashier_user_id, receipt_number, subtotal, grand_total, paid_total, balance_due)
     VALUES ($1, $2, $3, $4, 'AMB-UNASSIGNED-001', '100.00', '100.00', '100.00', '0.00')`,
    [unassignedSaleId, tenantId, unassignedBranchId, user.rows[0].id],
  );

  const { authAndTenantsRouter } = await import('../routes/authAndTenants.ts');
  const { posAndSalesRouter } = await import('../routes/posAndSales.ts');
  const app = express();
  app.use(express.json());
  app.use(authAndTenantsRouter);
  app.use(posAndSalesRouter);
  server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  baseUrl = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  if (server) {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => error ? reject(error) : resolve())
    );
  }
  if (pool) {
    await pool.query('DELETE FROM returns WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM sales WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM cashier_shifts WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM audit_logs WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM tenant_user_branches WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM tenant_users WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM branches WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM tenants WHERE id = $1', [tenantId]);
    await pool.query('DELETE FROM users WHERE uid = $1', [userUid]);
    await pool.end();
  }
  if (originalFetch) globalThis.fetch = originalFetch;
});

test('cashier /me response includes only assigned branches and their register data', async () => {
  const response = await fetch(`${baseUrl}/me`, {
    headers: {
      authorization: 'Bearer ' + accessToken,
      'x-tenant-id': tenantId,
    },
  });
  assert.equal(response.status, 200);
  const body = await response.json() as {
    data: {
      branches: Array<{ id: string }>;
      openBranchRegisters: Record<string, unknown>;
      nextShiftFloats: Record<string, unknown>;
    };
  };

  assert.deepEqual(body.data.branches.map((branch) => branch.id), [assignedBranchId]);
  assert.deepEqual(Object.keys(body.data.openBranchRegisters), [assignedBranchId]);
  assert.deepEqual(Object.keys(body.data.nextShiftFloats), [assignedBranchId]);
  assert.equal(body.data.branches.some((branch) => branch.id === unassignedBranchId), false);

  const unassignedShift = await pool.query(
    'SELECT paid_outs_total FROM cashier_shifts WHERE tenant_id = $1 AND branch_id = $2',
    [tenantId, unassignedBranchId],
  );
  assert.equal(unassignedShift.rows[0].paid_outs_total, '900.00');
});


test('cashier cannot process a return for a sale in an unassigned branch', async () => {
  const response = await fetch(`${baseUrl}/sales/${unassignedSaleId}/returns`, {
    method: 'POST',
    headers: {
      authorization: 'Bearer ' + accessToken,
      'x-tenant-id': tenantId,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      reason: 'Branch access isolation test',
      items: [{ saleItemId: 'd4111111-4111-4111-8111-111111111111', quantity: '1' }],
    }),
  });
  assert.equal(response.status, 404);
  const body = await response.json() as { error: string };
  assert.equal(body.error, 'Original sale or line item not found.');
});
