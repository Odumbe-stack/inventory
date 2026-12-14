import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createServer, type Server } from 'node:http';
import { Pool } from 'pg';

const databaseUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
if (!databaseUrl) throw new Error('TEST_DATABASE_URL must point to an isolated PostgreSQL test database.');

process.env.DATABASE_URL = databaseUrl;
process.env.DATABASE_SSL = 'false';
process.env.SUPABASE_URL = 'https://quotation-test.supabase.co';
process.env.SUPABASE_ANON_KEY = 'quotation-test-anon-key';

const tenantId = 'a7111111-7111-4111-8111-111111111112';
const branchId = 'b7111111-7111-4111-8111-111111111112';
const unitId = 'c7111111-7111-4111-8111-111111111112';
const productId = 'd7111111-7111-4111-8111-111111111112';
const ownerUid = 'e7111111-7111-4111-8111-111111111112';
const shiftId = 'f7111111-7111-4111-8111-111111111112';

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
    if (url.hostname === 'quotation-test.supabase.co' && url.pathname.endsWith('/auth/v1/user')) {
      return new Response(JSON.stringify({
        id: ownerUid,
        email: 'owner@quotation-test.test',
        user_metadata: { full_name: 'Quotation Test Owner' },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return originalFetch(input, init);
  }) as typeof globalThis.fetch;

  await pool.query(
    "INSERT INTO tenants (id, name, slug, allow_negative_stock, tax_rate, enable_shifts) VALUES ($1, 'Quotation Test', 'quotation-test', false, '0.00', true)",
    [tenantId],
  );
  await pool.query(
    "INSERT INTO branches (id, tenant_id, name, code) VALUES ($1, $2, 'Quotation Test Branch', 'QT1')",
    [branchId, tenantId],
  );
  const owner = await pool.query(
    "INSERT INTO users (uid, email, full_name) VALUES ($1, 'owner@quotation-test.test', 'Quotation Test Owner') RETURNING id",
    [ownerUid],
  );
  ownerDbId = owner.rows[0].id;
  await pool.query(
    "INSERT INTO tenant_users (tenant_id, user_id, email, display_name, role, permissions, status) VALUES ($1, $2, 'owner@quotation-test.test', 'Quotation Test Owner', 'owner', '[]'::jsonb, 'active')",
    [tenantId, ownerDbId],
  );
  await pool.query(
    "INSERT INTO units_of_measure (id, tenant_id, code, name, precision) VALUES ($1, $2, 'EA', 'Each', 0)",
    [unitId, tenantId],
  );
  await pool.query(
    "INSERT INTO products (id, tenant_id, sku, name, base_unit_id, purchase_cost, selling_price, taxable, allow_decimal_quantity) VALUES ($1, $2, 'QUOTE-001', 'Quotation Test Product', $3, '60.00', '100.00', false, false)",
    [productId, tenantId, unitId],
  );
  await pool.query(
    "INSERT INTO product_units (tenant_id, product_id, unit_id, base_factor, selling_price, is_default_sale_unit, is_default_purchase_unit) VALUES ($1, $2, $3, '1.000', '100.00', true, true)",
    [tenantId, productId, unitId],
  );
  await pool.query(
    "INSERT INTO inventory_balances (tenant_id, branch_id, product_id, quantity) VALUES ($1, $2, $3, '10.000')",
    [tenantId, branchId, productId],
  );
  await pool.query(
    `INSERT INTO cashier_shifts
      (id, tenant_id, branch_id, cashier_user_id, status, opening_float, cash_sales_total, cash_refunds_total, paid_outs_total, expected_cash)
     VALUES ($1, $2, $3, $4, 'open', '20.00', '0.00', '0.00', '0.00', '20.00')`,
    [shiftId, tenantId, branchId, ownerDbId],
  );

  const { quotationsRouter } = await import('../routes/quotations.ts');
  const app = express();
  app.use(express.json());
  app.use(quotationsRouter);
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
    await pool.query('DELETE FROM sale_items WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM sales WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM quotation_items WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM quotations WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM stock_movements WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM inventory_balances WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM cashier_shifts WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM product_units WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM products WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM units_of_measure WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM tenant_users WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM branches WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM tenants WHERE id = $1', [tenantId]);
    await pool.query('DELETE FROM users WHERE uid = $1', [ownerUid]);
    await pool.end();
  }
  if (originalFetch) globalThis.fetch = originalFetch;
});

const authHeaders = {
  authorization: 'Bearer quotation-owner-token',
  'content-type': 'application/json',
  'x-tenant-id': tenantId,
};

async function createQuote(quantity: string) {
  const response = await fetch(`${baseUrl}/quotations`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({
      branchId,
      status: 'active',
      items: [{ productId, unitId, quantity }],
    }),
  });
  assert.equal(response.status, 201);
  const body = await response.json() as { data: { id: string; quoteNumber: string; status: string; grandTotal: string } };
  return body.data;
}

async function finalizeQuote(quoteId: string, amount: string) {
  return fetch(`${baseUrl}/quotations/${quoteId}/finalize`, {
    method: 'POST',
    headers: { ...authHeaders, 'idempotency-key': 'quote-finalize-' + quoteId },
    body: JSON.stringify({ payments: [{ method: 'cash', amount }] }),
  });
}

test('creating a quotation does not reduce stock; finalizing converts it to one sale and deducts stock once', async () => {
  const before = await pool.query('SELECT quantity FROM inventory_balances WHERE tenant_id = $1 AND product_id = $2', [tenantId, productId]);
  const quote = await createQuote('2');
  assert.equal(quote.status, 'active');
  assert.equal(Number(quote.grandTotal), 200);

  const afterCreate = await pool.query('SELECT quantity FROM inventory_balances WHERE tenant_id = $1 AND product_id = $2', [tenantId, productId]);
  assert.deepEqual(afterCreate.rows, before.rows);

  const finalized = await finalizeQuote(quote.id, '200.00');
  assert.equal(finalized.status, 201);
  const body = await finalized.json() as { data: { quotation: { status: string; convertedSaleId: string }; sale: { id: string; grandTotal: string } } };
  assert.equal(body.data.quotation.status, 'converted');
  assert.ok(body.data.quotation.convertedSaleId);
  assert.equal(Number(body.data.sale.grandTotal), 200);

  const afterFinalize = await pool.query('SELECT quantity FROM inventory_balances WHERE tenant_id = $1 AND product_id = $2', [tenantId, productId]);
  assert.equal(Number(afterFinalize.rows[0].quantity), Number(before.rows[0].quantity) - 2);
  const sales = await pool.query('SELECT COUNT(*)::int AS count FROM sales WHERE tenant_id = $1', [tenantId]);
  assert.equal(sales.rows[0].count, 1);

  const duplicate = await finalizeQuote(quote.id, '200.00');
  assert.equal(duplicate.status, 409);
  const afterDuplicate = await pool.query('SELECT quantity FROM inventory_balances WHERE tenant_id = $1 AND product_id = $2', [tenantId, productId]);
  assert.deepEqual(afterDuplicate.rows, afterFinalize.rows);
});

test('underpaid quotation finalization leaves the quote active and inventory unchanged', async () => {
  const quote = await createQuote('1');
  const beforeStock = await pool.query('SELECT quantity FROM inventory_balances WHERE tenant_id = $1 AND product_id = $2', [tenantId, productId]);
  const beforeSales = await pool.query('SELECT COUNT(*)::int AS count FROM sales WHERE tenant_id = $1', [tenantId]);

  const response = await finalizeQuote(quote.id, '99.00');
  assert.equal(response.status, 422);

  const afterQuote = await pool.query('SELECT status, converted_sale_id FROM quotations WHERE id = $1', [quote.id]);
  const afterStock = await pool.query('SELECT quantity FROM inventory_balances WHERE tenant_id = $1 AND product_id = $2', [tenantId, productId]);
  const afterSales = await pool.query('SELECT COUNT(*)::int AS count FROM sales WHERE tenant_id = $1', [tenantId]);
  assert.equal(afterQuote.rows[0].status, 'active');
  assert.equal(afterQuote.rows[0].converted_sale_id, null);
  assert.deepEqual(afterStock.rows, beforeStock.rows);
  assert.equal(afterSales.rows[0].count, beforeSales.rows[0].count);
});

test('quotation finalization audit failure rolls back sale, stock, drawer and quote status', async () => {
  const quote = await createQuote('1');
  const beforeStock = await pool.query('SELECT quantity FROM inventory_balances WHERE tenant_id = $1 AND product_id = $2', [tenantId, productId]);
  const beforeShift = await pool.query('SELECT cash_sales_total, expected_cash FROM cashier_shifts WHERE id = $1', [shiftId]);
  const beforeSales = await pool.query('SELECT COUNT(*)::int AS count FROM sales WHERE tenant_id = $1', [tenantId]);
  await pool.query("CREATE OR REPLACE FUNCTION reject_quotation_finalize_audit() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN IF NEW.action = ''QUOTATION_FINALIZED_TO_SALE'' THEN RAISE EXCEPTION ''intentional quotation finalization audit failure''; END IF; RETURN NEW; END;'");
  await pool.query('CREATE TRIGGER reject_quotation_finalize_audit_trigger BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION reject_quotation_finalize_audit()');
  try {
    const response = await finalizeQuote(quote.id, '100.00');
    assert.equal(response.status, 500);

    const afterQuote = await pool.query('SELECT status, converted_sale_id FROM quotations WHERE id = $1', [quote.id]);
    const afterStock = await pool.query('SELECT quantity FROM inventory_balances WHERE tenant_id = $1 AND product_id = $2', [tenantId, productId]);
    const afterShift = await pool.query('SELECT cash_sales_total, expected_cash FROM cashier_shifts WHERE id = $1', [shiftId]);
    const afterSales = await pool.query('SELECT COUNT(*)::int AS count FROM sales WHERE tenant_id = $1', [tenantId]);
    assert.equal(afterQuote.rows[0].status, 'active');
    assert.equal(afterQuote.rows[0].converted_sale_id, null);
    assert.deepEqual(afterStock.rows, beforeStock.rows);
    assert.deepEqual(afterShift.rows, beforeShift.rows);
    assert.equal(afterSales.rows[0].count, beforeSales.rows[0].count);
  } finally {
    await pool.query('DROP TRIGGER IF EXISTS reject_quotation_finalize_audit_trigger ON audit_logs');
    await pool.query('DROP FUNCTION IF EXISTS reject_quotation_finalize_audit()');
  }
});
