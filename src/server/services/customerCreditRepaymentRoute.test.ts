import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createServer, type Server } from 'node:http';
import { Pool } from 'pg';

const databaseUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
if (!databaseUrl) throw new Error('TEST_DATABASE_URL must point to an isolated PostgreSQL test database.');

process.env.DATABASE_URL = databaseUrl;
process.env.DATABASE_SSL = 'false';
process.env.SUPABASE_URL = 'https://credit-repayment-test.supabase.co';
process.env.SUPABASE_ANON_KEY = 'credit-repayment-test-anon-key';

const tenantId = 'a5111111-5111-4111-8111-111111111111';
const branchId = 'b5111111-5111-4111-8111-111111111111';
const customerId = 'c5111111-5111-4111-8111-111111111111';
const ownerUid = 'd5111111-5111-4111-8111-111111111111';
const shiftId = 'e5111111-5111-4111-8111-111111111111';
const cashInvoiceId = 'f5111111-5111-4111-8111-111111111111';
const mpesaInvoiceId = 'a6111111-6111-4111-8111-111111111111';
const rollbackInvoiceId = 'b6111111-6111-4111-8111-111111111111';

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
    if (url.hostname === 'credit-repayment-test.supabase.co' && url.pathname.endsWith('/auth/v1/user')) {
      return new Response(JSON.stringify({
        id: ownerUid,
        email: 'owner@credit-repayment.test',
        user_metadata: { full_name: 'Credit Repayment Test Owner' },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return originalFetch(input, init);
  }) as typeof globalThis.fetch;

  await pool.query(
    "INSERT INTO tenants (id, name, slug, allow_negative_stock, tax_rate, enable_shifts) VALUES ($1, 'Credit Repayment Test', 'credit-repayment-test', false, '0.00', true)",
    [tenantId],
  );
  await pool.query(
    "INSERT INTO branches (id, tenant_id, name, code) VALUES ($1, $2, 'Credit Repayment Branch', 'CRT1')",
    [branchId, tenantId],
  );
  const owner = await pool.query(
    "INSERT INTO users (uid, email, full_name) VALUES ($1, 'owner@credit-repayment.test', 'Credit Repayment Test Owner') RETURNING id",
    [ownerUid],
  );
  ownerDbId = owner.rows[0].id;
  await pool.query(
    "INSERT INTO tenant_users (tenant_id, user_id, email, display_name, role, permissions, status) VALUES ($1, $2, 'owner@credit-repayment.test', 'Credit Repayment Test Owner', 'owner', '[]'::jsonb, 'active')",
    [tenantId, ownerDbId],
  );
  await pool.query(
    "INSERT INTO customers (id, tenant_id, name, credit_limit, allow_credit) VALUES ($1, $2, 'Repayment Test Customer', '500.00', true)",
    [customerId, tenantId],
  );
  await pool.query(
    `INSERT INTO cashier_shifts
      (id, tenant_id, branch_id, cashier_user_id, status, opening_float, cash_sales_total, cash_refunds_total, paid_outs_total, expected_cash)
     VALUES ($1, $2, $3, $4, 'open', '50.00', '10.00', '0.00', '0.00', '60.00')`,
    [shiftId, tenantId, branchId, ownerDbId],
  );
  await pool.query(
    `INSERT INTO sales
      (id, tenant_id, branch_id, shift_id, customer_id, cashier_user_id, receipt_number,
       subtotal, grand_total, paid_total, balance_due)
     VALUES
      ($1, $2, $3, $4, $5, $6, 'CRT-CASH-001', '100.00', '100.00', '20.00', '80.00'),
      ($7, $2, $3, $4, $5, $6, 'CRT-MPESA-001', '50.00', '50.00', '0.00', '50.00'),
      ($8, $2, $3, $4, $5, $6, 'CRT-ROLLBACK-001', '30.00', '30.00', '0.00', '30.00')`,
    [cashInvoiceId, tenantId, branchId, shiftId, customerId, ownerDbId, mpesaInvoiceId, rollbackInvoiceId],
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
    await pool.query('DELETE FROM payments WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM sales WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM cashier_shifts WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM customers WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM tenant_users WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM branches WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM tenants WHERE id = $1', [tenantId]);
    await pool.query('DELETE FROM users WHERE uid = $1', [ownerUid]);
    await pool.end();
  }
  if (originalFetch) globalThis.fetch = originalFetch;
});

const authHeaders = {
  authorization: 'Bearer credit-repayment-owner-token',
  'content-type': 'application/json',
  'x-tenant-id': tenantId,
};

async function repay(saleId: string, amount: string, method = 'mpesa', providerReference?: string) {
  return fetch(`${baseUrl}/customers/${customerId}/payments`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ saleId, amount, method, providerReference }),
  });
}

test('cash credit repayment updates invoice and expected drawer cash atomically', async () => {
  const response = await repay(cashInvoiceId, '20.00', 'cash');
  assert.equal(response.status, 201);
  const body = await response.json() as { invoice: { paidTotal: string; balanceDue: string }; data: { paymentType: string; amount: string } };
  assert.equal(body.data.paymentType, 'credit_repayment');
  assert.equal(Number(body.data.amount), 20);
  assert.equal(Number(body.invoice.paidTotal), 40);
  assert.equal(Number(body.invoice.balanceDue), 60);

  const shift = await pool.query('SELECT cash_sales_total, expected_cash FROM cashier_shifts WHERE id = $1', [shiftId]);
  assert.equal(Number(shift.rows[0].cash_sales_total), 30);
  assert.equal(Number(shift.rows[0].expected_cash), 80);
});

test('credit repayment idempotency prevents duplicate posting and rejects reference reuse with changed details', async () => {
  const first = await repay(mpesaInvoiceId, '10.00', 'mpesa', 'CREDIT-REPAY-REF-001');
  assert.equal(first.status, 201);
  const duplicate = await repay(mpesaInvoiceId, '10.00', 'mpesa', 'CREDIT-REPAY-REF-001');
  assert.equal(duplicate.status, 200);
  const duplicateBody = await duplicate.json() as { deduplicated: boolean };
  assert.equal(duplicateBody.deduplicated, true);

  const reused = await repay(mpesaInvoiceId, '11.00', 'mpesa', 'CREDIT-REPAY-REF-001');
  assert.equal(reused.status, 409);

  const invoice = await pool.query('SELECT paid_total, balance_due FROM sales WHERE id = $1', [mpesaInvoiceId]);
  assert.equal(Number(invoice.rows[0].paid_total), 10);
  assert.equal(Number(invoice.rows[0].balance_due), 40);
  const payments = await pool.query("SELECT COUNT(*)::int AS count FROM payments WHERE tenant_id = $1 AND sale_id = $2 AND payment_type = 'credit_repayment'", [tenantId, mpesaInvoiceId]);
  assert.equal(payments.rows[0].count, 1);
});

test('repayment above invoice balance is rejected without changing invoice, payment ledger or drawer', async () => {
  const beforeInvoice = await pool.query('SELECT paid_total, balance_due FROM sales WHERE id = $1', [cashInvoiceId]);
  const beforeShift = await pool.query('SELECT cash_sales_total, expected_cash FROM cashier_shifts WHERE id = $1', [shiftId]);
  const beforePayments = await pool.query("SELECT COUNT(*)::int AS count FROM payments WHERE tenant_id = $1 AND sale_id = $2", [tenantId, cashInvoiceId]);

  const response = await repay(cashInvoiceId, '61.00', 'cash');
  assert.equal(response.status, 422);

  const afterInvoice = await pool.query('SELECT paid_total, balance_due FROM sales WHERE id = $1', [cashInvoiceId]);
  const afterShift = await pool.query('SELECT cash_sales_total, expected_cash FROM cashier_shifts WHERE id = $1', [shiftId]);
  const afterPayments = await pool.query("SELECT COUNT(*)::int AS count FROM payments WHERE tenant_id = $1 AND sale_id = $2", [tenantId, cashInvoiceId]);
  assert.deepEqual(afterInvoice.rows, beforeInvoice.rows);
  assert.deepEqual(afterShift.rows, beforeShift.rows);
  assert.equal(afterPayments.rows[0].count, beforePayments.rows[0].count);
});

test('cash credit repayment requires an open cashier shift', async () => {
  await pool.query("UPDATE cashier_shifts SET status = 'closed', closed_at = now() WHERE id = $1", [shiftId]);
  const response = await repay(rollbackInvoiceId, '5.00', 'cash');
  assert.equal(response.status, 409);
  const invoice = await pool.query('SELECT paid_total, balance_due FROM sales WHERE id = $1', [rollbackInvoiceId]);
  assert.equal(Number(invoice.rows[0].paid_total), 0);
  assert.equal(Number(invoice.rows[0].balance_due), 30);
  const payments = await pool.query('SELECT COUNT(*)::int AS count FROM payments WHERE tenant_id = $1 AND sale_id = $2', [tenantId, rollbackInvoiceId]);
  assert.equal(payments.rows[0].count, 0);
});

test('credit repayment audit failure rolls back payment, invoice and drawer totals', async () => {
  await pool.query("UPDATE cashier_shifts SET status = 'open', closed_at = NULL WHERE id = $1", [shiftId]);
  const beforeInvoice = await pool.query('SELECT paid_total, balance_due FROM sales WHERE id = $1', [rollbackInvoiceId]);
  const beforeShift = await pool.query('SELECT cash_sales_total, expected_cash FROM cashier_shifts WHERE id = $1', [shiftId]);
  await pool.query("CREATE OR REPLACE FUNCTION reject_credit_repayment_audit() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN IF NEW.action = ''CUSTOMER_CREDIT_REPAYMENT'' THEN RAISE EXCEPTION ''intentional credit repayment audit failure''; END IF; RETURN NEW; END;'");
  await pool.query('CREATE TRIGGER reject_credit_repayment_audit_trigger BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION reject_credit_repayment_audit()');
  try {
    const response = await repay(rollbackInvoiceId, '5.00', 'cash');
    assert.equal(response.status, 500);
    const afterInvoice = await pool.query('SELECT paid_total, balance_due FROM sales WHERE id = $1', [rollbackInvoiceId]);
    const afterShift = await pool.query('SELECT cash_sales_total, expected_cash FROM cashier_shifts WHERE id = $1', [shiftId]);
    const payments = await pool.query('SELECT COUNT(*)::int AS count FROM payments WHERE tenant_id = $1 AND sale_id = $2', [tenantId, rollbackInvoiceId]);
    assert.deepEqual(afterInvoice.rows, beforeInvoice.rows);
    assert.deepEqual(afterShift.rows, beforeShift.rows);
    assert.equal(payments.rows[0].count, 0);
  } finally {
    await pool.query('DROP TRIGGER IF EXISTS reject_credit_repayment_audit_trigger ON audit_logs');
    await pool.query('DROP FUNCTION IF EXISTS reject_credit_repayment_audit()');
  }
});
