import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createServer, type Server } from 'node:http';
import { Pool } from 'pg';

const databaseUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
if (!databaseUrl) throw new Error('TEST_DATABASE_URL must point to an isolated PostgreSQL test database.');

process.env.DATABASE_URL = databaseUrl;
process.env.DATABASE_SSL = 'false';
process.env.SUPABASE_URL = 'https://supplier-payment-test.supabase.co';
process.env.SUPABASE_ANON_KEY = 'supplier-payment-test-anon-key';

const tenantId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const otherTenantId = '99999999-9999-4999-8999-999999999999';
const branchOneId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const branchTwoId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const supplierOneId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const supplierTwoId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const purchaseOrderOneId = '11111111-1111-4111-8111-111111111111';
const purchaseOrderTwoId = '22222222-2222-4222-8222-222222222222';
const paymentKey = '33333333-3333-4333-8333-333333333333';

let pool: Pool;
let server: Server;
let baseUrl: string;
let originalFetch: typeof globalThis.fetch;

const identities: Record<string, { id: string; email: string; user_metadata: { full_name: string } }> = {
  'owner-test-token': {
    id: '44444444-4444-4444-8444-444444444444',
    email: 'owner@supplier-payment.test',
    user_metadata: { full_name: 'Payment Test Owner' },
  },
  'cashier-test-token': {
    id: '88888888-8888-4888-8888-888888888888',
    email: 'cashier@supplier-payment.test',
    user_metadata: { full_name: 'Payment Test Cashier' },
  },
  'procurement-test-token': {
    id: '55555555-5555-4555-8555-555555555555',
    email: 'procurement@supplier-payment.test',
    user_metadata: { full_name: 'Payment Test Procurement' },
  },
};

before(async () => {
  pool = new Pool({ connectionString: databaseUrl, ssl: false });

  // Mock only Supabase Auth's get-user endpoint. All application database
  // operations still run through the real PostgreSQL-backed route and middleware.
  originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    if (url.hostname === 'supplier-payment-test.supabase.co' && url.pathname.endsWith('/auth/v1/user')) {
      const headers = new Headers(init?.headers || (input instanceof Request ? input.headers : undefined));
      const token = (headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
      const identity = identities[token];
      return identity
        ? new Response(JSON.stringify(identity), { status: 200, headers: { 'content-type': 'application/json' } })
        : new Response(JSON.stringify({ message: 'Invalid token' }), { status: 401, headers: { 'content-type': 'application/json' } });
    }
    return originalFetch(input, init);
  }) as typeof globalThis.fetch;

  await pool.query(
    `INSERT INTO tenants (id, name, slug) VALUES ($1, 'Supplier Payment Test', 'supplier-payment-test')`,
    [tenantId]
  );
  await pool.query(
    `INSERT INTO tenants (id, name, slug) VALUES ($1, 'Other Test Tenant', 'supplier-payment-other-test')`,
    [otherTenantId]
  );
  await pool.query(
    `INSERT INTO branches (id, tenant_id, name, code) VALUES
      ($1, $3, 'Test Branch One', 'TST1'),
      ($2, $3, 'Test Branch Two', 'TST2')`,
    [branchOneId, branchTwoId, tenantId]
  );
  await pool.query(
    `INSERT INTO suppliers (id, tenant_id, name) VALUES
      ($1, $3, 'Test Supplier One'),
      ($2, $3, 'Test Supplier Two')`,
    [supplierOneId, supplierTwoId, tenantId]
  );
  await pool.query(
    `INSERT INTO tenant_users (tenant_id, email, display_name, role, permissions, status)
     VALUES
      ($1, 'owner@supplier-payment.test', 'Payment Test Owner', 'owner', '[]'::jsonb, 'active'),
      ($1, 'procurement@supplier-payment.test', 'Payment Test Procurement', 'procurement', '["purchasing:manage"]'::jsonb, 'active'),
      ($1, 'cashier@supplier-payment.test', 'Payment Test Cashier', 'cashier', '[]'::jsonb, 'active')`,
    [tenantId]
  );
  const membership = await pool.query(
    `SELECT id FROM tenant_users WHERE tenant_id = $1 AND email = 'procurement@supplier-payment.test'`,
    [tenantId]
  );
  await pool.query(
    `INSERT INTO tenant_user_branches (tenant_id, tenant_user_id, branch_id) VALUES ($1, $2, $3)`,
    [tenantId, membership.rows[0].id, branchOneId]
  );
  await pool.query(
    `INSERT INTO purchase_orders (id, tenant_id, branch_id, supplier_id, po_number, status, total_amount, received_amount, paid_amount)
     VALUES
      ($1, $3, $4, $5, 'TEST-PO-001', 'received', 100, 100, 0),
      ($2, $3, $6, $7, 'TEST-PO-002', 'received', 100, 100, 0)`,
    [purchaseOrderOneId, purchaseOrderTwoId, tenantId, branchOneId, supplierOneId, branchTwoId, supplierTwoId]
  );

  const { purchasingAndContactsRouter } = await import('../routes/purchasingAndContacts.ts');
  const app = express();
  app.use(express.json());
  app.use(purchasingAndContactsRouter);
  server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  baseUrl = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  if (server) await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  if (pool) {
    await pool.query('DELETE FROM audit_logs WHERE tenant_id = ANY($1::uuid[])', [[tenantId, otherTenantId]]);
    await pool.query('DELETE FROM supplier_payments WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM purchase_orders WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM tenant_user_branches WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM tenant_users WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM suppliers WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM branches WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM tenants WHERE id = ANY($1::uuid[])', [[tenantId, otherTenantId]]);
    await pool.query("DELETE FROM users WHERE uid IN ('44444444-4444-4444-8444-444444444444', '55555555-5555-4555-8555-555555555555', '88888888-8888-4888-8888-888888888888')");
    await pool.end();
  }
  if (originalFetch) globalThis.fetch = originalFetch;
});

async function submit(token: string, body: Record<string, unknown>, requestedTenantId = tenantId) {
  return fetch(`${baseUrl}/supplier-payments`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      'x-tenant-id': requestedTenantId,
    },
    body: JSON.stringify(body),
  });
}

const paymentBody = (overrides: Record<string, unknown> = {}) => ({
  supplierId: supplierOneId,
  purchaseOrderId: purchaseOrderOneId,
  amount: '30.00',
  method: 'bank_transfer',
  reference: 'TEST-TRANSFER-001',
  notes: 'Isolated integration test',
  idempotencyKey: paymentKey,
  ...overrides,
});

test('authenticated supplier payment enforces permissions, branch scope, balance and idempotency against PostgreSQL', async () => {
  const noPermission = await submit('cashier-test-token', paymentBody());
  assert.equal(noPermission.status, 403, 'authenticated cashier without purchasing permission must be denied');

  const crossTenant = await submit('owner-test-token', paymentBody(), otherTenantId);
  assert.equal(crossTenant.status, 403, 'a membership in one business must not grant access to another tenant');

  const forbidden = await submit('procurement-test-token', paymentBody({ purchaseOrderId: purchaseOrderTwoId, supplierId: supplierTwoId }));
  assert.equal(forbidden.status, 403, 'procurement user assigned only to branch one cannot pay a branch two order');

  const created = await submit('owner-test-token', paymentBody());
  assert.equal(created.status, 201);
  const createdBody = await created.json() as { data: { id: string; amount: string }; duplicate: boolean };
  assert.equal(createdBody.duplicate, false);
  assert.equal(Number(createdBody.data.amount), 30);

  const retry = await submit('owner-test-token', paymentBody());
  assert.equal(retry.status, 200);
  const retryBody = await retry.json() as { data: { id: string }; duplicate: boolean };
  assert.equal(retryBody.duplicate, true);
  assert.equal(retryBody.data.id, createdBody.data.id);

  const reusedKey = await submit('owner-test-token', paymentBody({ amount: '31.00' }));
  assert.equal(reusedKey.status, 409);

  const overpayment = await submit('owner-test-token', paymentBody({ amount: '80.00', idempotencyKey: '66666666-6666-4666-8666-666666666666' }));
  assert.equal(overpayment.status, 422);

  const wrongSupplier = await submit('owner-test-token', paymentBody({ supplierId: supplierTwoId, idempotencyKey: '77777777-7777-4777-8777-777777777777' }));
  assert.equal(wrongSupplier.status, 422);

  const paymentRows = await pool.query(
    'SELECT id, amount FROM supplier_payments WHERE tenant_id = $1 AND purchase_order_id = $2',
    [tenantId, purchaseOrderOneId]
  );
  assert.equal(paymentRows.rowCount, 1, 'only one payment row should exist after retry and rejected requests');

  const po = await pool.query('SELECT paid_amount FROM purchase_orders WHERE id = $1', [purchaseOrderOneId]);
  assert.equal(Number(po.rows[0].paid_amount), 30, 'purchase order paid amount should increase exactly once');

  const audit = await pool.query(
    `SELECT id FROM audit_logs WHERE tenant_id = $1 AND action = 'SUPPLIER_PAYMENT_RECORDED' AND entity_id = $2`,
    [tenantId, createdBody.data.id]
  );
  assert.equal(audit.rowCount, 1, 'one audit record should be written for the payment');

  // Two simultaneous requests using the same key must create one payment.
  const concurrentKey = 'aaaaaaaa-1111-4111-8111-111111111111';
  const concurrentBody = paymentBody({ supplierId: supplierTwoId, purchaseOrderId: purchaseOrderTwoId, amount: '15.00', idempotencyKey: concurrentKey });
  const concurrentResponses = await Promise.all([submit('owner-test-token', concurrentBody), submit('owner-test-token', concurrentBody)]);
  assert.deepEqual(concurrentResponses.map((response) => response.status).sort(), [200, 201]);
  const concurrentRows = await pool.query('SELECT id FROM supplier_payments WHERE tenant_id = $1 AND purchase_order_id = $2 AND idempotency_key = $3', [tenantId, purchaseOrderTwoId, concurrentKey]);
  assert.equal(concurrentRows.rowCount, 1, 'concurrent retries must persist one payment');
  const concurrentPo = await pool.query('SELECT paid_amount FROM purchase_orders WHERE id = $1', [purchaseOrderTwoId]);
  assert.equal(Number(concurrentPo.rows[0].paid_amount), 15);

  // Force audit logging to fail and prove the payment and PO update roll back.
  await pool.query("CREATE OR REPLACE FUNCTION reject_supplier_payment_audit() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN IF NEW.action = ''SUPPLIER_PAYMENT_RECORDED'' THEN RAISE EXCEPTION ''intentional integration-test audit failure''; END IF; RETURN NEW; END;'");
  await pool.query('CREATE TRIGGER reject_supplier_payment_audit_trigger BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION reject_supplier_payment_audit()');
  try {
    const failed = await submit('owner-test-token', paymentBody({ amount: '10.00', idempotencyKey: 'bbbbbbbb-1111-4111-8111-111111111111' }));
    assert.equal(failed.status, 500);
    const afterFailure = await pool.query('SELECT id FROM supplier_payments WHERE tenant_id = $1 AND purchase_order_id = $2', [tenantId, purchaseOrderOneId]);
    assert.equal(afterFailure.rowCount, 1, 'payment insert must roll back when audit logging fails');
    const poAfterFailure = await pool.query('SELECT paid_amount FROM purchase_orders WHERE id = $1', [purchaseOrderOneId]);
    assert.equal(Number(poAfterFailure.rows[0].paid_amount), 30, 'purchase order balance update must roll back with the payment');
  } finally {
    await pool.query('DROP TRIGGER IF EXISTS reject_supplier_payment_audit_trigger ON audit_logs');
    await pool.query('DROP FUNCTION IF EXISTS reject_supplier_payment_audit()');
  }
});
