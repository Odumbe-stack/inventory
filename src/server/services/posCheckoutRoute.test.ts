import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createServer, type Server } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { Pool } from 'pg';

const databaseUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
if (!databaseUrl) throw new Error('TEST_DATABASE_URL must point to an isolated PostgreSQL test database.');

process.env.DATABASE_URL = databaseUrl;
process.env.DATABASE_SSL = 'false';
process.env.SUPABASE_URL = 'https://pos-checkout-test.supabase.co';
process.env.SUPABASE_ANON_KEY = 'pos-checkout-test-anon-key';

const tenantId = 'a7111111-7111-4111-8111-111111111111';
const branchId = 'b7111111-7111-4111-8111-111111111111';
const unitId = 'c7111111-7111-4111-8111-111111111111';
const productId = 'd7111111-7111-4111-8111-111111111111';
const customerId = 'e7111111-7111-4111-8111-111111111111';
const shiftId = 'f7111111-7111-4111-8111-111111111111';
const ownerUid = 'a8111111-8111-4111-8111-111111111111';
const noPosUid = 'a8111111-8111-4111-8111-111111111112';
const branchStaffUid = 'a8111111-8111-4111-8111-111111111113';
const otherBranchId = 'b7111111-7111-4111-8111-111111111112';
const checkoutRequestId = 'ws_CO_POS_CHECKOUT_TEST_001';
const callbackToken = randomBytes(32).toString('hex');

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
    if (url.hostname === 'pos-checkout-test.supabase.co' && url.pathname.endsWith('/auth/v1/user')) {
      const authHeaders = new Headers(input instanceof Request ? input.headers : undefined);
      new Headers(init?.headers).forEach((value, key) => authHeaders.set(key, value));
      const bearer = authHeaders.get('authorization')?.replace(/^Bearer\\s+/i, '') || '';
      const identities: Record<string, { id: string; email: string; name: string }> = {
        'pos-checkout-no-permission-token': { id: noPosUid, email: 'staff-no-pos@pos-checkout.test', name: 'Staff Without POS Permission' },
        'pos-checkout-branch-token': { id: branchStaffUid, email: 'staff-branch@pos-checkout.test', name: 'Branch-Limited Staff' },
      };
      const identity = identities[bearer] || { id: ownerUid, email: 'owner@pos-checkout.test', name: 'POS Checkout Test Owner' };
      return new Response(JSON.stringify({
        id: identity.id,
        email: identity.email,
        user_metadata: { full_name: identity.name },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return originalFetch(input, init);
  }) as typeof globalThis.fetch;

;

  await pool.query(
    "INSERT INTO tenants (id, name, slug, allow_negative_stock, tax_rate, enable_shifts) VALUES ($1, 'POS Checkout Test', 'pos-checkout-test', false, '0.00', true)",
    [tenantId],
  );
  await pool.query(
    "INSERT INTO branches (id, tenant_id, name, code) VALUES ($1, $2, 'POS Checkout Test Branch', 'PCT1')",
    [branchId, tenantId],
  );
  const owner = await pool.query(
    "INSERT INTO users (uid, email, full_name) VALUES ($1, 'owner@pos-checkout.test', 'POS Checkout Test Owner') RETURNING id",
    [ownerUid],
  );
  ownerDbId = owner.rows[0].id;
  await pool.query(
    "INSERT INTO tenant_users (tenant_id, user_id, email, display_name, role, permissions, status) VALUES ($1, $2, 'owner@pos-checkout.test', 'POS Checkout Test Owner', 'owner', '[]'::jsonb, 'active')",
    [tenantId, ownerDbId],
  );
  await pool.query(
    "INSERT INTO branches (id, tenant_id, name, code) VALUES ($1, $2, 'POS Checkout Restricted Branch', 'PCT2')",
    [otherBranchId, tenantId],
  );
  const noPosUser = await pool.query(
    "INSERT INTO users (uid, email, full_name) VALUES ($1, 'staff-no-pos@pos-checkout.test', 'Staff Without POS Permission') RETURNING id",
    [noPosUid],
  );
  await pool.query(
    `INSERT INTO tenant_users (tenant_id, user_id, email, display_name, role, permissions, permissions_initialized, branch_assignments_initialized, status) VALUES ($1, $2, 'staff-no-pos@pos-checkout.test', 'Staff Without POS Permission', 'cashier', '[]'::jsonb, true, true, 'active') RETURNING id`,
    [tenantId, noPosUser.rows[0].id],
  );
  const branchUser = await pool.query(
    "INSERT INTO users (uid, email, full_name) VALUES ($1, 'staff-branch@pos-checkout.test', 'Branch-Limited Staff') RETURNING id",
    [branchStaffUid],
  );
  const branchMembership = await pool.query(
    `INSERT INTO tenant_users (tenant_id, user_id, email, display_name, role, permissions, permissions_initialized, branch_assignments_initialized, status) VALUES ($1, $2, 'staff-branch@pos-checkout.test', 'Branch-Limited Staff', 'cashier', '[\"pos:sell\",\"sales:view\"]'::jsonb, true, true, 'active') RETURNING id`,
    [tenantId, branchUser.rows[0].id],
  );
  await pool.query(
    "INSERT INTO tenant_user_branches (tenant_id, tenant_user_id, branch_id) VALUES ($1, $2, $3)",
    [tenantId, branchMembership.rows[0].id, otherBranchId],
  );
  await pool.query(
    "INSERT INTO units_of_measure (id, tenant_id, code, name, precision) VALUES ($1, $2, 'EA', 'Each', 0)",
    [unitId, tenantId],
  );
  await pool.query(
    "INSERT INTO products (id, tenant_id, sku, name, base_unit_id, selling_price, purchase_cost, taxable, allow_decimal_quantity) VALUES ($1, $2, 'POS-TEST-001', 'Checkout Test Product', $3, '100.00', '60.00', false, false)",
    [productId, tenantId, unitId],
  );
  await pool.query(
    "INSERT INTO product_units (tenant_id, product_id, unit_id, base_factor, selling_price, is_default_sale_unit) VALUES ($1, $2, $3, '1.000', '100.00', true)",
    [tenantId, productId, unitId],
  );
  await pool.query(
    "INSERT INTO inventory_balances (tenant_id, branch_id, product_id, quantity) VALUES ($1, $2, $3, '20.000')",
    [tenantId, branchId, productId],
  );
  await pool.query(
    "INSERT INTO customers (id, tenant_id, name, credit_limit, allow_credit) VALUES ($1, $2, 'Checkout Credit Customer', '500.00', true)",
    [customerId, tenantId],
  );
  await pool.query(
    "INSERT INTO cashier_shifts (id, tenant_id, branch_id, cashier_user_id, status, opening_float, cash_sales_total, cash_refunds_total, paid_outs_total, expected_cash) VALUES ($1, $2, $3, $4, 'open', '50.00', '0.00', '0.00', '0.00', '50.00')",
    [shiftId, tenantId, branchId, ownerDbId],
  );

  const { posAndSalesRouter } = await import('../routes/posAndSales.ts');
  const { mpesaRouter } = await import('../routes/mpesa.ts');
  const { requireAuth, requireTenantContext } = await import('../middleware.ts');
  const app = express();
  app.use(express.json());
  app.use(posAndSalesRouter);
  app.use(mpesaRouter);
  app.get('/__test/context', requireAuth, requireTenantContext, (req: any, res) => res.json({ role: req.effectiveRole, branchAccessAll: req.branchAccessAll, branchIds: req.branchIds, permissions: req.permissions }));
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
    await pool.query('DELETE FROM mpesa_payment_intents WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM stock_movements WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM sale_items WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM sales WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM cashier_shifts WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM inventory_balances WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM customers WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM product_units WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM products WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM units_of_measure WHERE id = $1', [unitId]);
    await pool.query('DELETE FROM tenant_user_branches WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM tenant_users WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM branches WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM tenants WHERE id = $1', [tenantId]);
    await pool.query('DELETE FROM users WHERE uid = ANY($1::text[])', [[ownerUid, noPosUid, branchStaffUid]]);
    await pool.end();
  }
  if (originalFetch) globalThis.fetch = originalFetch;
});

const authHeaders = {
  authorization: 'Bearer pos-checkout-owner-token',
  'content-type': 'application/json',
  'x-tenant-id': tenantId,
};

async function checkout(payments: Array<{ method: string; amount: string; providerReference?: string }>, key: string, customer = false) {
  return fetch(`${baseUrl}/sales`, {
    method: 'POST',
    headers: { ...authHeaders, 'idempotency-key': key },
    body: JSON.stringify({
      branchId,
      customerId: customer ? customerId : undefined,
      items: [{ productId, unitId, quantity: '1' }],
      payments,
    }),
  });
}

test('split cash and card checkout creates one sale, reduces stock once and counts only cash in the drawer', async () => {
  const response = await checkout([
    { method: 'cash', amount: '40.00' },
    { method: 'card', amount: '60.00' },
  ], 'pos-checkout-split-001');
  assert.equal(response.status, 201);
  const body = await response.json() as { data: { id: string; grandTotal: string; paidTotal: string; balanceDue: string; payments: Array<{ method: string; amount: string }> } };
  assert.equal(Number(body.data.grandTotal), 100);
  assert.equal(Number(body.data.paidTotal), 100);
  assert.equal(Number(body.data.balanceDue), 0);
  assert.deepEqual(body.data.payments.map((p) => [p.method, Number(p.amount)]), [['cash', 40], ['card', 60]]);

  const stock = await pool.query('SELECT quantity FROM inventory_balances WHERE tenant_id = $1 AND product_id = $2', [tenantId, productId]);
  assert.equal(Number(stock.rows[0].quantity), 19);
  const shift = await pool.query('SELECT cash_sales_total, expected_cash FROM cashier_shifts WHERE id = $1', [shiftId]);
  assert.equal(Number(shift.rows[0].cash_sales_total), 40);
  assert.equal(Number(shift.rows[0].expected_cash), 90);
});

test('cash plus customer-credit checkout records the outstanding balance and counts only cash tender', async () => {
  const response = await checkout([
    { method: 'cash', amount: '20.00' },
    { method: 'credit', amount: '80.00' },
  ], 'pos-checkout-credit-001', true);
  assert.equal(response.status, 201);
  const body = await response.json() as { data: { id: string; paidTotal: string; balanceDue: string } };
  assert.equal(Number(body.data.paidTotal), 20);
  assert.equal(Number(body.data.balanceDue), 80);

  const sale = await pool.query('SELECT customer_id, balance_due FROM sales WHERE id = $1', [body.data.id]);
  assert.equal(sale.rows[0].customer_id, customerId);
  assert.equal(Number(sale.rows[0].balance_due), 80);
  const shift = await pool.query('SELECT cash_sales_total, expected_cash FROM cashier_shifts WHERE id = $1', [shiftId]);
  assert.equal(Number(shift.rows[0].cash_sales_total), 60);
  assert.equal(Number(shift.rows[0].expected_cash), 110);
});

test('repeated checkout idempotency key returns the original sale without another stock deduction or cash posting', async () => {
  const first = await checkout([{ method: 'cash', amount: '100.00' }], 'pos-checkout-idempotent-001');
  assert.equal(first.status, 201);
  const firstBody = await first.json() as { data: { id: string } };
  const second = await checkout([{ method: 'cash', amount: '100.00' }], 'pos-checkout-idempotent-001');
  assert.equal(second.status, 200);
  const secondBody = await second.json() as { data: { id: string; deduplicated?: boolean } };
  assert.equal(secondBody.data.id, firstBody.data.id);
  assert.equal(secondBody.data.deduplicated, true);

  const stock = await pool.query('SELECT quantity FROM inventory_balances WHERE tenant_id = $1 AND product_id = $2', [tenantId, productId]);
  assert.equal(Number(stock.rows[0].quantity), 17);
  const count = await pool.query("SELECT COUNT(*)::int AS count FROM sales WHERE tenant_id = $1 AND idempotency_key = 'pos-checkout-idempotent-001'", [tenantId]);
  assert.equal(count.rows[0].count, 1);
});

test('M-Pesa callback is authenticated and persisted once; confirmed checkout finalizes once with split cash and M-Pesa', async () => {
  const tokenHash = createHash('sha256').update(callbackToken).digest('hex');
  const checkoutPayload = {
    branchId,
    items: [{ productId, unitId, quantity: '1' }],
    payments: [{ method: 'cash', amount: '25.00' }, { method: 'mpesa', amount: '75.00' }],
  };
  await pool.query(
    `INSERT INTO mpesa_payment_intents
      (tenant_id, branch_id, created_by, phone_number, amount, account_reference, checkout_request_id,
       checkout_payload, callback_token_hash, status)
     VALUES ($1,$2,$3,'254712345678','75.00','HIMS-POS-TEST',$4,$5,$6,'pending')`,
    [tenantId, branchId, ownerDbId, checkoutRequestId, JSON.stringify(checkoutPayload), tokenHash],
  );
  const callbackBody = {
    Body: { stkCallback: {
      MerchantRequestID: 'merchant-test-001',
      CheckoutRequestID: checkoutRequestId,
      ResultCode: 0,
      ResultDesc: 'The service request is processed successfully.',
      CallbackMetadata: { Item: [
        { Name: 'Amount', Value: 75 },
        { Name: 'MpesaReceiptNumber', Value: 'QAB123TEST' },
        { Name: 'TransactionDate', Value: 20261214181000 },
        { Name: 'PhoneNumber', Value: 254712345678 },
      ] },
    } },
  };
  const invalid = await fetch(`${baseUrl}/mpesa/callback?token=${'0'.repeat(64)}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(callbackBody),
  });
  assert.equal(invalid.status, 403);

  const callback = await fetch(`${baseUrl}/mpesa/callback?token=${callbackToken}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(callbackBody),
  });
  assert.equal(callback.status, 200);
  const duplicate = await fetch(`${baseUrl}/mpesa/callback?token=${callbackToken}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(callbackBody),
  });
  assert.equal(duplicate.status, 200);

  const intent = await pool.query('SELECT status, callback_payload, mpesa_receipt_number FROM mpesa_payment_intents WHERE checkout_request_id = $1', [checkoutRequestId]);
  assert.equal(intent.rows[0].status, 'callback_received');
  assert.equal(intent.rows[0].mpesa_receipt_number, 'QAB123TEST');
  assert.ok(intent.rows[0].callback_payload);

  // STK Query is the separate trusted confirmation step. Set its persisted result
  // in the isolated fixture to exercise the real guarded sale-finalization route.
  await pool.query("UPDATE mpesa_payment_intents SET status = 'succeeded', result_code = 0 WHERE checkout_request_id = $1", [checkoutRequestId]);

  const finalize = () => fetch(`${baseUrl}/mpesa/complete-sale`, {
    method: 'POST', headers: authHeaders, body: JSON.stringify({ checkoutRequestId }),
  });
  const first = await finalize();
  assert.equal(first.status, 201);
  const firstBody = await first.json() as { data: { id: string; payments: Array<{ method: string; amount: string; providerReference: string | null }> } };
  assert.deepEqual(firstBody.data.payments.map((p) => [p.method, Number(p.amount), p.providerReference]), [
    ['cash', 25, null],
    ['mpesa', 75, 'QAB123TEST'],
  ]);
  const second = await finalize();
  assert.equal(second.status, 200);
  const secondBody = await second.json() as { data: { id: string }; alreadyCompleted: boolean };
  assert.equal(secondBody.data.id, firstBody.data.id);
  assert.equal(secondBody.alreadyCompleted, true);

  const stock = await pool.query('SELECT quantity FROM inventory_balances WHERE tenant_id = $1 AND product_id = $2', [tenantId, productId]);
  assert.equal(Number(stock.rows[0].quantity), 16);
  const shift = await pool.query('SELECT cash_sales_total, expected_cash FROM cashier_shifts WHERE id = $1', [shiftId]);
  assert.equal(Number(shift.rows[0].cash_sales_total), 185);
  assert.equal(Number(shift.rows[0].expected_cash), 235);
  const mpesaPayments = await pool.query("SELECT COUNT(*)::int AS count FROM payments WHERE tenant_id = $1 AND method = 'mpesa' AND provider_reference = 'QAB123TEST'", [tenantId]);
  assert.equal(mpesaPayments.rows[0].count, 1);
});


test('insufficient stock rejects checkout without creating sale, payment, movement or drawer changes', async () => {
  const key = 'pos-checkout-insufficient-stock-001';
  const beforeStock = await pool.query('SELECT quantity FROM inventory_balances WHERE tenant_id = $1 AND product_id = $2', [tenantId, productId]);
  const beforeShift = await pool.query('SELECT cash_sales_total, expected_cash FROM cashier_shifts WHERE id = $1', [shiftId]);
  const beforeSales = await pool.query('SELECT COUNT(*)::int AS count FROM sales WHERE tenant_id = $1', [tenantId]);
  const beforeMovements = await pool.query('SELECT COUNT(*)::int AS count FROM stock_movements WHERE tenant_id = $1', [tenantId]);
  const response = await fetch(`${baseUrl}/sales`, {
    method: 'POST',
    headers: { ...authHeaders, 'idempotency-key': key },
    body: JSON.stringify({
      branchId,
      items: [{ productId, unitId, quantity: '999' }],
      payments: [{ method: 'cash', amount: '99900.00' }],
    }),
  });
  assert.equal(response.status, 409);
  const body = await response.json() as { error: string };
  assert.match(body.error, /Insufficient stock/);

  const afterStock = await pool.query('SELECT quantity FROM inventory_balances WHERE tenant_id = $1 AND product_id = $2', [tenantId, productId]);
  const afterShift = await pool.query('SELECT cash_sales_total, expected_cash FROM cashier_shifts WHERE id = $1', [shiftId]);
  const afterSales = await pool.query('SELECT COUNT(*)::int AS count FROM sales WHERE tenant_id = $1', [tenantId]);
  const afterMovements = await pool.query('SELECT COUNT(*)::int AS count FROM stock_movements WHERE tenant_id = $1', [tenantId]);
  assert.equal(Number(afterStock.rows[0].quantity), Number(beforeStock.rows[0].quantity));
  assert.deepEqual(afterShift.rows[0], beforeShift.rows[0]);
  assert.equal(afterSales.rows[0].count, beforeSales.rows[0].count);
  assert.equal(afterMovements.rows[0].count, beforeMovements.rows[0].count);
});

test('underpaid checkout is rejected without changing stock or cash drawer totals', async () => {
  const beforeStock = await pool.query('SELECT quantity FROM inventory_balances WHERE tenant_id = $1 AND product_id = $2', [tenantId, productId]);
  const beforeShift = await pool.query('SELECT cash_sales_total, expected_cash FROM cashier_shifts WHERE id = $1', [shiftId]);
  const response = await checkout([{ method: 'cash', amount: '99.99' }], 'pos-checkout-underpaid-001');
  assert.equal(response.status, 422);
  const body = await response.json() as { error: string };
  assert.match(body.error, /less than the sale grand total/i);
  const afterStock = await pool.query('SELECT quantity FROM inventory_balances WHERE tenant_id = $1 AND product_id = $2', [tenantId, productId]);
  const afterShift = await pool.query('SELECT cash_sales_total, expected_cash FROM cashier_shifts WHERE id = $1', [shiftId]);
  assert.equal(Number(afterStock.rows[0].quantity), Number(beforeStock.rows[0].quantity));
  assert.deepEqual(afterShift.rows[0], beforeShift.rows[0]);
});

test('manual M-Pesa reference is rejected so an unconfirmed payment cannot create a sale', async () => {
  const beforeStock = await pool.query('SELECT quantity FROM inventory_balances WHERE tenant_id = $1 AND product_id = $2', [tenantId, productId]);
  const beforeSales = await pool.query('SELECT COUNT(*)::int AS count FROM sales WHERE tenant_id = $1', [tenantId]);
  const response = await checkout([{ method: 'mpesa', amount: '100.00', providerReference: 'MANUAL-UNCONFIRMED' }], 'pos-checkout-manual-mpesa-001');
  assert.equal(response.status, 400);
  const body = await response.json() as { error: string };
  assert.match(body.error, /must be confirmed through STK Push/i);
  const afterStock = await pool.query('SELECT quantity FROM inventory_balances WHERE tenant_id = $1 AND product_id = $2', [tenantId, productId]);
  const afterSales = await pool.query('SELECT COUNT(*)::int AS count FROM sales WHERE tenant_id = $1', [tenantId]);
  assert.equal(Number(afterStock.rows[0].quantity), Number(beforeStock.rows[0].quantity));
  assert.equal(afterSales.rows[0].count, beforeSales.rows[0].count);
});


// M-Pesa failure and callback-integrity regression coverage. These tests use
// synthetic Daraja callback payloads and the isolated PostgreSQL test database.
async function createMpesaIntent(checkoutId: string, token: string) {
  const checkoutPayload = {
    branchId,
    items: [{ productId, unitId, quantity: '1' }],
    payments: [{ method: 'cash', amount: '25.00' }, { method: 'mpesa', amount: '75.00' }],
  };
  await pool.query(
    `INSERT INTO mpesa_payment_intents
      (tenant_id, branch_id, created_by, phone_number, amount, account_reference, checkout_request_id,
       checkout_payload, callback_token_hash, status)
     VALUES ($1,$2,$3,'254712345678','75.00',$4,$5,$6,$7,'pending')`,
    [tenantId, branchId, ownerDbId, 'HIMS-' + checkoutId, checkoutId, JSON.stringify(checkoutPayload), createHash('sha256').update(token).digest('hex')],
  );
}

function mpesaCallback(checkoutId: string, resultCode: number, amount = 75, phone = 254712345678, receipt = 'QAB123TEST') {
  const metadata = resultCode === 0 ? [
    { Name: 'Amount', Value: amount },
    { Name: 'MpesaReceiptNumber', Value: receipt },
    { Name: 'TransactionDate', Value: 20261214181000 },
    { Name: 'PhoneNumber', Value: phone },
  ] : undefined;
  return { Body: { stkCallback: {
    MerchantRequestID: 'merchant-' + checkoutId,
    CheckoutRequestID: checkoutId,
    ResultCode: resultCode,
    ResultDesc: resultCode === 0 ? 'The service request is processed successfully.' : 'The request was cancelled or failed.',
    ...(metadata ? { CallbackMetadata: { Item: metadata } } : {}),
  } } };
}

async function postMpesaCallback(checkoutId: string, token: string, payload: unknown) {
  return fetch(`${baseUrl}/mpesa/callback?token=${token}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

test('failed or cancelled M-Pesa callback cannot finalize a sale or change stock and drawer', async () => {
  const checkoutId = 'ws_CO_POS_FAILED_001';
  const token = randomBytes(32).toString('hex');
  await createMpesaIntent(checkoutId, token);
  const beforeStock = await pool.query('SELECT quantity FROM inventory_balances WHERE tenant_id = $1 AND product_id = $2', [tenantId, productId]);
  const beforeShift = await pool.query('SELECT cash_sales_total, expected_cash FROM cashier_shifts WHERE id = $1', [shiftId]);

  const callback = await postMpesaCallback(checkoutId, token, mpesaCallback(checkoutId, 1032));
  assert.equal(callback.status, 200);
  const intent = await pool.query('SELECT status, result_code, callback_payload FROM mpesa_payment_intents WHERE checkout_request_id = $1', [checkoutId]);
  assert.equal(intent.rows[0].status, 'failed');
  assert.equal(Number(intent.rows[0].result_code), 1032);
  assert.ok(intent.rows[0].callback_payload);

  const complete = await fetch(`${baseUrl}/mpesa/complete-sale`, {
    method: 'POST', headers: authHeaders, body: JSON.stringify({ checkoutRequestId: checkoutId }),
  });
  assert.equal(complete.status, 409);
  const afterStock = await pool.query('SELECT quantity FROM inventory_balances WHERE tenant_id = $1 AND product_id = $2', [tenantId, productId]);
  const afterShift = await pool.query('SELECT cash_sales_total, expected_cash FROM cashier_shifts WHERE id = $1', [shiftId]);
  const sales = await pool.query('SELECT COUNT(*)::int AS count FROM sales WHERE tenant_id = $1 AND idempotency_key = $2', [tenantId, 'mpesa:' + checkoutId]);
  const payments = await pool.query("SELECT COUNT(*)::int AS count FROM payments p JOIN sales s ON s.id = p.sale_id WHERE s.tenant_id = $1 AND s.idempotency_key = $2 AND p.method = 'mpesa'", [tenantId, 'mpesa:' + checkoutId]);
  assert.equal(Number(afterStock.rows[0].quantity), Number(beforeStock.rows[0].quantity));
  assert.deepEqual(afterShift.rows[0], beforeShift.rows[0]);
  assert.equal(sales.rows[0].count, 0);
  assert.equal(payments.rows[0].count, 0);
});

test('a later conflicting failure callback cannot overwrite the first successful callback', async () => {
  const checkoutId = 'ws_CO_POS_CALLBACK_ORDER_001';
  const token = randomBytes(32).toString('hex');
  await createMpesaIntent(checkoutId, token);

  const success = await postMpesaCallback(checkoutId, token, mpesaCallback(checkoutId, 0, 75, 254712345678, 'QABORDER01'));
  assert.equal(success.status, 200);
  const conflictingFailure = await postMpesaCallback(checkoutId, token, mpesaCallback(checkoutId, 1032));
  assert.equal(conflictingFailure.status, 200);

  const intent = await pool.query('SELECT status, result_code, mpesa_receipt_number FROM mpesa_payment_intents WHERE checkout_request_id = $1', [checkoutId]);
  assert.equal(intent.rows[0].status, 'callback_received');
  assert.equal(Number(intent.rows[0].result_code), 0);
  assert.equal(intent.rows[0].mpesa_receipt_number, 'QABORDER01');
});

test('M-Pesa finalization rejects callback amount and phone mismatches without posting a sale', async () => {
  const cases = [
    { id: 'ws_CO_POS_BAD_AMOUNT_001', amount: 74, phone: 254712345678, receipt: 'QABAMOUNT01' },
    { id: 'ws_CO_POS_BAD_PHONE_001', amount: 75, phone: 254711111111, receipt: 'QABPHONE001' },
  ];
  const beforeStock = await pool.query('SELECT quantity FROM inventory_balances WHERE tenant_id = $1 AND product_id = $2', [tenantId, productId]);
  const beforeShift = await pool.query('SELECT cash_sales_total, expected_cash FROM cashier_shifts WHERE id = $1', [shiftId]);

  for (const entry of cases) {
    const token = randomBytes(32).toString('hex');
    await createMpesaIntent(entry.id, token);
    const callback = await postMpesaCallback(entry.id, token, mpesaCallback(entry.id, 0, entry.amount, entry.phone, entry.receipt));
    assert.equal(callback.status, 200);
    // Simulate the separately authenticated successful STK Query result.
    await pool.query("UPDATE mpesa_payment_intents SET status = 'succeeded', result_code = 0 WHERE checkout_request_id = $1", [entry.id]);
    const complete = await fetch(`${baseUrl}/mpesa/complete-sale`, {
      method: 'POST', headers: authHeaders, body: JSON.stringify({ checkoutRequestId: entry.id }),
    });
    assert.equal(complete.status, 409);
    const intent = await pool.query('SELECT sale_id FROM mpesa_payment_intents WHERE checkout_request_id = $1', [entry.id]);
    assert.equal(intent.rows[0].sale_id, null);
  }

  const afterStock = await pool.query('SELECT quantity FROM inventory_balances WHERE tenant_id = $1 AND product_id = $2', [tenantId, productId]);
  const afterShift = await pool.query('SELECT cash_sales_total, expected_cash FROM cashier_shifts WHERE id = $1', [shiftId]);
  const sales = await pool.query("SELECT COUNT(*)::int AS count FROM sales WHERE tenant_id = $1 AND idempotency_key IN ('mpesa:ws_CO_POS_BAD_AMOUNT_001','mpesa:ws_CO_POS_BAD_PHONE_001')", [tenantId]);
  const payments = await pool.query("SELECT COUNT(*)::int AS count FROM payments p JOIN sales s ON s.id = p.sale_id WHERE s.tenant_id = $1 AND s.idempotency_key IN ('mpesa:ws_CO_POS_BAD_AMOUNT_001','mpesa:ws_CO_POS_BAD_PHONE_001') AND p.method = 'mpesa'", [tenantId]);
  assert.equal(Number(afterStock.rows[0].quantity), Number(beforeStock.rows[0].quantity));
  assert.deepEqual(afterShift.rows[0], beforeShift.rows[0]);
  assert.equal(sales.rows[0].count, 0);
  assert.equal(payments.rows[0].count, 0);
});

test('M-Pesa callback rejects malformed token and checkout request identifier', async () => {
  const malformed = await fetch(`${baseUrl}/mpesa/callback?token=not-a-token`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ Body: { stkCallback: { CheckoutRequestID: 'ws_CO_BAD', ResultCode: 0 } } }),
  });
  assert.equal(malformed.status, 403);
  const missingId = await fetch(`${baseUrl}/mpesa/callback?token=${callbackToken}`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ Body: { stkCallback: { ResultCode: 0 } } }),
  });
  assert.equal(missingId.status, 403);
});


test('concurrent checkouts cannot sell the same final stock unit twice', async () => {
  const keys = ['pos-concurrent-stock-cashier-a-001', 'pos-concurrent-stock-cashier-b-001'];
  await pool.query('UPDATE inventory_balances SET quantity = 1 WHERE tenant_id = $1 AND branch_id = $2 AND product_id = $3', [tenantId, branchId, productId]);
  const beforeShift = await pool.query('SELECT cash_sales_total, expected_cash FROM cashier_shifts WHERE id = $1', [shiftId]);
  const send = (key: string) => checkout([{ method: 'cash', amount: '100.00' }], key);
  const responses = await Promise.all(keys.map(send));
  const statuses = responses.map((response) => response.status).sort((a, b) => a - b);
  assert.deepEqual(statuses, [201, 409]);

  const stock = await pool.query('SELECT quantity FROM inventory_balances WHERE tenant_id = $1 AND branch_id = $2 AND product_id = $3', [tenantId, branchId, productId]);
  const sales = await pool.query('SELECT id, idempotency_key FROM sales WHERE tenant_id = $1 AND idempotency_key = ANY($2::text[])', [tenantId, keys]);
  const payments = await pool.query('SELECT p.id FROM payments p JOIN sales s ON s.id = p.sale_id WHERE s.tenant_id = $1 AND s.idempotency_key = ANY($2::text[])', [tenantId, keys]);
  const movements = await pool.query("SELECT id FROM stock_movements WHERE tenant_id = $1 AND movement_type = 'sale' AND source_id IN (SELECT id::text FROM sales WHERE tenant_id = $1 AND idempotency_key = ANY($2::text[]))", [tenantId, keys]);
  const afterShift = await pool.query('SELECT cash_sales_total, expected_cash FROM cashier_shifts WHERE id = $1', [shiftId]);

  assert.equal(Number(stock.rows[0].quantity), 0);
  assert.equal(sales.rows.length, 1);
  assert.equal(payments.rows.length, 1);
  assert.equal(movements.rows.length, 1);
  assert.equal(Number(afterShift.rows[0].cash_sales_total) - Number(beforeShift.rows[0].cash_sales_total), 100);
  assert.equal(Number(afterShift.rows[0].expected_cash) - Number(beforeShift.rows[0].expected_cash), 100);
});


test('POS API enforces authentication, permission, tenant and branch boundaries', async () => {
  const body = {
    branchId,
    items: [{ productId, unitId, quantity: '1' }],
    payments: [{ method: 'cash', amount: '100.00' }],
  };
  const unauthenticated = await fetch(`${baseUrl}/sales`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  assert.equal(unauthenticated.status, 401);

  const noPosHeaders = { ...authHeaders, authorization: 'Bearer pos-checkout-no-permission-token' };
  const noPosContextResponse = await fetch(`${baseUrl}/__test/context`, { headers: noPosHeaders });
  const noPosContext = await noPosContextResponse.json() as { role: string; permissions: string[] };
  assert.equal(noPosContext.role, 'cashier');
  assert.ok(!noPosContext.permissions.includes('pos:sell'));
  const noPermission = await fetch(`${baseUrl}/sales`, {
    method: 'POST',
    headers: noPosHeaders,
    body: JSON.stringify(body),
  });
  assert.equal(noPermission.status, 403);

  const branchLimitedHeaders = {
    ...authHeaders,
    authorization: 'Bearer pos-checkout-branch-token',
  };
  const contextResponse = await fetch(`${baseUrl}/__test/context`, { headers: branchLimitedHeaders });
  const context = await contextResponse.json() as { role: string; branchAccessAll: boolean; branchIds: string[]; permissions: string[] };
  assert.equal(context.role, 'cashier');
  assert.equal(context.branchAccessAll, false);
  assert.deepEqual(context.branchIds, [otherBranchId]);
  assert.ok(context.permissions.includes('pos:sell'));
  await pool.query(
    "INSERT INTO mpesa_payment_intents (tenant_id, branch_id, created_by, phone_number, amount, account_reference, checkout_request_id, status) VALUES ($1, $2, $3, '254712345678', '75.00', 'HIMS-BRANCH-SCOPE', 'ws_CO_BRANCH_SCOPE_001', 'pending')",
    [tenantId, branchId, ownerDbId],
  );
  const wrongBranch = await fetch(`${baseUrl}/mpesa/intents/ws_CO_BRANCH_SCOPE_001`, { headers: branchLimitedHeaders });
  assert.equal(wrongBranch.status, 404);

  const wrongTenant = await fetch(`${baseUrl}/sales`, {
    method: 'POST',
    headers: { ...branchLimitedHeaders, 'x-tenant-id': 'a7111111-7111-4111-8111-111111111199' },
    body: JSON.stringify(body),
  });
  assert.equal(wrongTenant.status, 403);

  const deniedAudit = await pool.query(
    "SELECT COUNT(*)::int AS count FROM audit_logs WHERE tenant_id = $1 AND action = 'PERMISSION_DENIED' AND actor_email = 'staff-no-pos@pos-checkout.test'",
    [tenantId],
  );
  assert.equal(deniedAudit.rows[0].count, 1);
});

test('STK Push validates Kenyan phone input before attempting Daraja configuration or network calls', async () => {
  const response = await fetch(`${baseUrl}/mpesa/stk-push`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ phoneNumber: '12345', amount: 75, branchId }),
  });
  assert.equal(response.status, 400);
  const body = await response.json() as { error: string };
  assert.match(body.error, /valid Kenyan Safaricom number/i);
});
