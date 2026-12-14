import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createServer, type Server } from 'node:http';
import { Pool } from 'pg';

const databaseUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
if (!databaseUrl) throw new Error('TEST_DATABASE_URL must point to an isolated PostgreSQL test database.');

process.env.DATABASE_URL = databaseUrl;
process.env.DATABASE_SSL = 'false';
process.env.SUPABASE_URL = 'https://expense-drawer-test.supabase.co';
process.env.SUPABASE_ANON_KEY = 'expense-drawer-test-anon-key';

const tenantId = 'a8111111-8111-4111-8111-111111111113';
const branchId = 'b8111111-8111-4111-8111-111111111113';
const noShiftBranchId = 'b8111111-8111-4111-8111-111111111114';
const ownerUid = 'c8111111-8111-4111-8111-111111111113';
const shiftId = 'd8111111-8111-4111-8111-111111111113';

let pool: Pool;
let server: Server;
let baseUrl: string;
let ownerDbId: number;
let originalFetch: typeof globalThis.fetch;

before(async () => {
  pool = new Pool({ connectionString: databaseUrl, ssl: false });
  originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    if (url.hostname === 'expense-drawer-test.supabase.co' && url.pathname.endsWith('/auth/v1/user')) {
      return new Response(JSON.stringify({
        id: ownerUid,
        email: 'owner@expense-drawer.test',
        user_metadata: { full_name: 'Expense Drawer Test Owner' },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return originalFetch(input, init);
  }) as typeof globalThis.fetch;

  await pool.query(
    "INSERT INTO tenants (id, name, slug, allow_negative_stock, tax_rate, enable_shifts) VALUES ($1, 'Expense Drawer Test', 'expense-drawer-test', false, '0.00', true)",
    [tenantId],
  );
  await pool.query(
    "INSERT INTO branches (id, tenant_id, name, code) VALUES ($1, $2, 'Expense Drawer Branch', 'ED1'), ($3, $2, 'No Shift Branch', 'ED2')",
    [branchId, tenantId, noShiftBranchId],
  );
  const owner = await pool.query(
    "INSERT INTO users (uid, email, full_name) VALUES ($1, 'owner@expense-drawer.test', 'Expense Drawer Test Owner') RETURNING id",
    [ownerUid],
  );
  ownerDbId = owner.rows[0].id;
  await pool.query(
    "INSERT INTO tenant_users (tenant_id, user_id, email, display_name, role, permissions, status) VALUES ($1, $2, 'owner@expense-drawer.test', 'Expense Drawer Test Owner', 'owner', '[]'::jsonb, 'active')",
    [tenantId, ownerDbId],
  );
  await pool.query(
    `INSERT INTO cashier_shifts
      (id, tenant_id, branch_id, cashier_user_id, status, opening_float, cash_sales_total,
       cash_refunds_total, paid_outs_total, expected_cash, counted_cash, variance)
     VALUES ($1, $2, $3, $4, 'open', '50.00', '100.00', '10.00', '5.00', '135.00', '130.00', '-5.00')`,
    [shiftId, tenantId, branchId, ownerDbId],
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
    await pool.query('DELETE FROM audit_logs WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM expenses WHERE tenant_id = $1', [tenantId]);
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
  authorization: 'Bearer expense-drawer-owner-token',
  'content-type': 'application/json',
  'x-tenant-id': tenantId,
};

async function recordExpense(amount: string, paymentMethod = 'cash', targetBranchId = branchId, category = 'Transport & Delivery') {
  return fetch(`${baseUrl}/expenses`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({
      branchId: targetBranchId,
      category,
      payee: 'Test Payee',
      amount,
      paymentMethod,
      expenseDate: '2026-12-14',
      description: 'Integration test expense',
    }),
  });
}

test('cash expense increments paid-outs and reduces expected cash while recalculating counted-cash variance', async () => {
  const response = await recordExpense('20.00');
  assert.equal(response.status, 201);
  const body = await response.json() as { data: { amount: string; paymentMethod: string } };
  assert.equal(Number(body.data.amount), 20);
  assert.equal(body.data.paymentMethod, 'cash');

  const shift = await pool.query(
    'SELECT paid_outs_total, expected_cash, counted_cash, variance FROM cashier_shifts WHERE id = $1',
    [shiftId],
  );
  assert.equal(Number(shift.rows[0].paid_outs_total), 25);
  assert.equal(Number(shift.rows[0].expected_cash), 115);
  assert.equal(Number(shift.rows[0].counted_cash), 130);
  assert.equal(Number(shift.rows[0].variance), 15);
});

test('M-Pesa and bank-transfer expenses do not reduce cash drawer totals', async () => {
  const before = await pool.query('SELECT paid_outs_total, expected_cash FROM cashier_shifts WHERE id = $1', [shiftId]);
  const mpesa = await recordExpense('10.00', 'mpesa', branchId, 'Utilities');
  assert.equal(mpesa.status, 201);
  const bank = await recordExpense('15.00', 'bank_transfer', branchId, 'Supplies');
  assert.equal(bank.status, 201);
  const afterState = await pool.query('SELECT paid_outs_total, expected_cash FROM cashier_shifts WHERE id = $1', [shiftId]);
  assert.deepEqual(afterState.rows, before.rows);
});

test('cash expense above available drawer balance is rejected without creating an expense', async () => {
  const beforeShift = await pool.query('SELECT paid_outs_total, expected_cash FROM cashier_shifts WHERE id = $1', [shiftId]);
  const beforeExpenses = await pool.query('SELECT COUNT(*)::int AS count FROM expenses WHERE tenant_id = $1', [tenantId]);
  const response = await recordExpense('200.00');
  assert.equal(response.status, 409);
  const afterShift = await pool.query('SELECT paid_outs_total, expected_cash FROM cashier_shifts WHERE id = $1', [shiftId]);
  const afterExpenses = await pool.query('SELECT COUNT(*)::int AS count FROM expenses WHERE tenant_id = $1', [tenantId]);
  assert.deepEqual(afterShift.rows, beforeShift.rows);
  assert.equal(afterExpenses.rows[0].count, beforeExpenses.rows[0].count);
});

test('cash expense requires an open shift in the selected branch', async () => {
  const beforeExpenses = await pool.query('SELECT COUNT(*)::int AS count FROM expenses WHERE tenant_id = $1', [tenantId]);
  const response = await recordExpense('5.00', 'cash', noShiftBranchId);
  assert.equal(response.status, 409);
  const afterExpenses = await pool.query('SELECT COUNT(*)::int AS count FROM expenses WHERE tenant_id = $1', [tenantId]);
  assert.equal(afterExpenses.rows[0].count, beforeExpenses.rows[0].count);
});

test('expense audit failure rolls back both expense record and cash drawer adjustment', async () => {
  const beforeShift = await pool.query('SELECT paid_outs_total, expected_cash FROM cashier_shifts WHERE id = $1', [shiftId]);
  const beforeExpenses = await pool.query('SELECT COUNT(*)::int AS count FROM expenses WHERE tenant_id = $1', [tenantId]);
  await pool.query("CREATE OR REPLACE FUNCTION reject_expense_audit() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN IF NEW.action = ''EXPENSE_RECORDED'' THEN RAISE EXCEPTION ''intentional expense audit failure''; END IF; RETURN NEW; END;'");
  await pool.query('CREATE TRIGGER reject_expense_audit_trigger BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION reject_expense_audit()');
  try {
    const response = await recordExpense('5.00');
    assert.equal(response.status, 500);
    const afterShift = await pool.query('SELECT paid_outs_total, expected_cash FROM cashier_shifts WHERE id = $1', [shiftId]);
    const afterExpenses = await pool.query('SELECT COUNT(*)::int AS count FROM expenses WHERE tenant_id = $1', [tenantId]);
    assert.deepEqual(afterShift.rows, beforeShift.rows);
    assert.equal(afterExpenses.rows[0].count, beforeExpenses.rows[0].count);
  } finally {
    await pool.query('DROP TRIGGER IF EXISTS reject_expense_audit_trigger ON audit_logs');
    await pool.query('DROP FUNCTION IF EXISTS reject_expense_audit()');
  }
});
