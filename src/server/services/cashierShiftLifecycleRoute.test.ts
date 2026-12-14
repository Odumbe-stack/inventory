import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createServer, type Server } from 'node:http';
import { Pool } from 'pg';

const databaseUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
if (!databaseUrl) throw new Error('TEST_DATABASE_URL must point to an isolated PostgreSQL test database.');

process.env.DATABASE_URL = databaseUrl;
process.env.DATABASE_SSL = 'false';
process.env.SUPABASE_URL = 'https://shift-lifecycle-test.supabase.co';
process.env.SUPABASE_ANON_KEY = 'shift-lifecycle-test-anon-key';

const tenantId = 'a9111111-9111-4111-8111-111111111113';
const branchId = 'b9111111-9111-4111-8111-111111111113';
const rollbackBranchId = 'b9111111-9111-4111-8111-111111111114';
const ownerUid = 'c9111111-9111-4111-8111-111111111113';

let pool: Pool;
let server: Server;
let baseUrl: string;
let ownerDbId: number;
let firstShiftId: string;
let secondShiftId: string;
let originalFetch: typeof globalThis.fetch;

before(async () => {
  pool = new Pool({ connectionString: databaseUrl, ssl: false });
  originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    if (url.hostname === 'shift-lifecycle-test.supabase.co' && url.pathname.endsWith('/auth/v1/user')) {
      return new Response(JSON.stringify({
        id: ownerUid,
        email: 'owner@shift-lifecycle.test',
        user_metadata: { full_name: 'Shift Lifecycle Test Owner' },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return originalFetch(input, init);
  }) as typeof globalThis.fetch;

  await pool.query(
    "INSERT INTO tenants (id, name, slug, allow_negative_stock, tax_rate, enable_shifts) VALUES ($1, 'Shift Lifecycle Test', 'shift-lifecycle-test', false, '0.00', true)",
    [tenantId],
  );
  await pool.query(
    "INSERT INTO branches (id, tenant_id, name, code) VALUES ($1, $2, 'Shift Lifecycle Branch', 'SL1'), ($3, $2, 'Rollback Branch', 'SL2')",
    [branchId, tenantId, rollbackBranchId],
  );
  const owner = await pool.query(
    "INSERT INTO users (uid, email, full_name) VALUES ($1, 'owner@shift-lifecycle.test', 'Shift Lifecycle Test Owner') RETURNING id",
    [ownerUid],
  );
  ownerDbId = owner.rows[0].id;
  await pool.query(
    "INSERT INTO tenant_users (tenant_id, user_id, email, display_name, role, permissions, status) VALUES ($1, $2, 'owner@shift-lifecycle.test', 'Shift Lifecycle Test Owner', 'owner', '[]'::jsonb, 'active')",
    [tenantId, ownerDbId],
  );

  const { posAndSalesRouter } = await import('../routes/posAndSales.ts');
  const app = express();
  app.use(express.json());
  app.use(posAndSalesRouter);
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
    await pool.query('DELETE FROM cashier_shifts WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM tenant_users WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM branches WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM tenants WHERE id = $1', [tenantId]);
    await pool.query('DELETE FROM users WHERE uid = $1', [ownerUid]);
    await pool.end();
  }
  if (originalFetch) globalThis.fetch = originalFetch;
});

const authHeaders = {
  authorization: 'Bearer shift-lifecycle-owner-token',
  'content-type': 'application/json',
  'x-tenant-id': tenantId,
};

async function openShift(targetBranchId: string, openingFloat: string) {
  return fetch(`${baseUrl}/shifts/open`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ branchId: targetBranchId, openingFloat }),
  });
}

async function closeShift(shiftId: string, countedCash: string, cashSubmitted: string, submittedTo = 'Bank') {
  return fetch(`${baseUrl}/shifts/${shiftId}/close`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ countedCash, cashSubmitted, submittedTo, varianceNotes: 'Shift close integration test' }),
  });
}

test('shift open, paid-out, close and carry-over preserve the authoritative drawer balance', async () => {
  const opened = await openShift(branchId, '50.00');
  assert.equal(opened.status, 201);
  const openedBody = await opened.json() as { data: { id: string; openingFloat: string; expectedCash: string } };
  firstShiftId = openedBody.data.id;
  assert.equal(Number(openedBody.data.openingFloat), 50);
  assert.equal(Number(openedBody.data.expectedCash), 50);

  const duplicateOpen = await openShift(branchId, '100.00');
  assert.equal(duplicateOpen.status, 409);

  const paidOut = await fetch(`${baseUrl}/shifts/${firstShiftId}/paid-out`, {
    method: 'POST', headers: authHeaders,
    body: JSON.stringify({ amount: '10.00', reason: 'Test cash purchase' }),
  });
  assert.equal(paidOut.status, 200);
  const paidOutBody = await paidOut.json() as { data: { paidOutsTotal: string; expectedCash: string } };
  assert.equal(Number(paidOutBody.data.paidOutsTotal), 10);
  assert.equal(Number(paidOutBody.data.expectedCash), 40);

  const excessivePaidOut = await fetch(`${baseUrl}/shifts/${firstShiftId}/paid-out`, {
    method: 'POST', headers: authHeaders,
    body: JSON.stringify({ amount: '41.00', reason: 'Exceeds available drawer' }),
  });
  assert.equal(excessivePaidOut.status, 422);

  const closed = await closeShift(firstShiftId, '35.00', '20.00');
  assert.equal(closed.status, 200);
  const closedBody = await closed.json() as { data: { status: string; expectedCash: string; variance: string; cashSubmitted: string; closingDrawerBalance: string; submittedTo: string } };
  assert.equal(closedBody.data.status, 'closed');
  assert.equal(Number(closedBody.data.expectedCash), 40);
  assert.equal(Number(closedBody.data.variance), -5);
  assert.equal(Number(closedBody.data.cashSubmitted), 20);
  assert.equal(Number(closedBody.data.closingDrawerBalance), 15);
  assert.equal(closedBody.data.submittedTo, 'Bank');

  const duplicateClose = await closeShift(firstShiftId, '35.00', '20.00');
  assert.equal(duplicateClose.status, 409);

  const nextOpen = await openShift(branchId, '999.00');
  assert.equal(nextOpen.status, 201);
  const nextBody = await nextOpen.json() as { data: { id: string; openingFloat: string; expectedCash: string } };
  secondShiftId = nextBody.data.id;
  assert.equal(Number(nextBody.data.openingFloat), 15);
  assert.equal(Number(nextBody.data.expectedCash), 15);
});

test('shift-close audit failure leaves the register open and does not persist close metadata', async () => {
  const before = await pool.query('SELECT status, expected_cash, counted_cash, variance FROM cashier_shifts WHERE id = $1', [secondShiftId]);
  await pool.query("CREATE OR REPLACE FUNCTION reject_shift_close_audit() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN IF NEW.action = ''SHIFT_CLOSED'' THEN RAISE EXCEPTION ''intentional shift close audit failure''; END IF; RETURN NEW; END;'");
  await pool.query('CREATE TRIGGER reject_shift_close_audit_trigger BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION reject_shift_close_audit()');
  try {
    const response = await closeShift(secondShiftId, '15.00', '0.00');
    assert.equal(response.status, 500);
    const afterState = await pool.query('SELECT status, expected_cash, counted_cash, variance FROM cashier_shifts WHERE id = $1', [secondShiftId]);
    assert.deepEqual(afterState.rows, before.rows);
  } finally {
    await pool.query('DROP TRIGGER IF EXISTS reject_shift_close_audit_trigger ON audit_logs');
    await pool.query('DROP FUNCTION IF EXISTS reject_shift_close_audit()');
  }
});

test('shift-open audit failure does not leave an orphaned open register', async () => {
  await pool.query("CREATE OR REPLACE FUNCTION reject_shift_open_audit() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN IF NEW.action = ''SHIFT_OPENED'' THEN RAISE EXCEPTION ''intentional shift open audit failure''; END IF; RETURN NEW; END;'");
  await pool.query('CREATE TRIGGER reject_shift_open_audit_trigger BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION reject_shift_open_audit()');
  try {
    const response = await openShift(rollbackBranchId, '25.00');
    assert.equal(response.status, 500);
    const shifts = await pool.query('SELECT COUNT(*)::int AS count FROM cashier_shifts WHERE tenant_id = $1 AND branch_id = $2', [tenantId, rollbackBranchId]);
    assert.equal(shifts.rows[0].count, 0);
  } finally {
    await pool.query('DROP TRIGGER IF EXISTS reject_shift_open_audit_trigger ON audit_logs');
    await pool.query('DROP FUNCTION IF EXISTS reject_shift_open_audit()');
  }
});
