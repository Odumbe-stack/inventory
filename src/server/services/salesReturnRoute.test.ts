import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createServer, type Server } from 'node:http';
import { Pool } from 'pg';

const databaseUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
if (!databaseUrl) throw new Error('TEST_DATABASE_URL must point to an isolated PostgreSQL test database.');

process.env.DATABASE_URL = databaseUrl;
process.env.DATABASE_SSL = 'false';
process.env.SUPABASE_URL = 'https://sales-return-test.supabase.co';
process.env.SUPABASE_ANON_KEY = 'sales-return-test-anon-key';

const tenantId = 'a5111111-5111-4111-8111-111111111111';
const branchId = 'b5111111-5111-4111-8111-111111111111';
const unitId = 'c5111111-5111-4111-8111-111111111111';
const sellableProductId = 'd5111111-5111-4111-8111-111111111111';
const damagedProductId = 'd5222222-5222-4222-8222-222222222222';
const duplicateProductId = 'd5333333-5333-4333-8333-333333333333';
const creditProductId = 'd5444444-5444-4444-8444-444444444444';
const rollbackProductId = 'd5555555-5555-4555-8555-555555555555';
const concurrentProductId = 'd5666666-5666-4666-8666-666666666666';
const drawerProductId = 'd5777777-5777-4777-8777-777777777777';
const lowDrawerProductId = 'd5888888-5888-4888-8888-888888888888';
const customerId = 'f5111111-5111-4111-8111-111111111111';
const mixedSaleId = 'a6111111-6111-4111-8111-111111111111';
const creditSaleId = 'a6222222-6222-4222-8222-222222222222';
const rollbackSaleId = 'a6333333-6333-4333-8333-333333333333';
const concurrentSaleId = 'a6444444-6444-4444-8444-444444444444';
const drawerSaleId = 'a6555555-6555-4555-8555-555555555555';
const lowDrawerSaleId = 'a6666666-6666-4666-8666-666666666666';
const sellableItemId = 'e5111111-5111-4111-8111-111111111111';
const damagedItemId = 'e5222222-5222-4222-8222-222222222222';
const duplicateItemId = 'e5333333-5333-4333-8333-333333333333';
const creditItemId = 'e5444444-5444-4444-8444-444444444444';
const rollbackItemId = 'e5555555-5555-4555-8555-555555555555';
const concurrentItemId = 'e5666666-5666-4666-8666-666666666666';
const drawerItemId = 'e5777777-5777-4777-8777-777777777777';
const lowDrawerItemId = 'e5888888-5888-4888-8888-888888888888';
const refundShiftId = 'b5222222-5222-4222-8222-222222222222';
const lowCashShiftId = 'b5333333-5333-4333-8333-333333333333';
const ownerUid = 'f6111111-6111-4111-8111-111111111111';

let pool: Pool;
let server: Server;
let baseUrl: string;
let originalFetch: typeof globalThis.fetch;
let ownerDbId: number;

before(async () => {
  pool = new Pool({ connectionString: databaseUrl, ssl: false });

  originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    if (url.hostname === 'sales-return-test.supabase.co' && url.pathname.endsWith('/auth/v1/user')) {
      return new Response(JSON.stringify({
        id: ownerUid,
        email: 'owner@sales-return.test',
        user_metadata: { full_name: 'Sales Return Test Owner' },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return originalFetch(input, init);
  }) as typeof globalThis.fetch;

  await pool.query(
    "INSERT INTO tenants (id, name, slug, allow_negative_stock) VALUES ($1, 'Sales Return Test', 'sales-return-test', false)",
    [tenantId],
  );
  await pool.query(
    "INSERT INTO branches (id, tenant_id, name, code) VALUES ($1, $2, 'Sales Return Test Branch', 'RET1')",
    [branchId, tenantId],
  );
  const owner = await pool.query(
    "INSERT INTO users (uid, email, full_name) VALUES ($1, 'owner@sales-return.test', 'Sales Return Test Owner') RETURNING id",
    [ownerUid],
  );
  ownerDbId = owner.rows[0].id;
  await pool.query(
    "INSERT INTO tenant_users (tenant_id, user_id, email, display_name, role, permissions, status) VALUES ($1, $2, 'owner@sales-return.test', 'Sales Return Test Owner', 'owner', '[]'::jsonb, 'active')",
    [tenantId, ownerDbId],
  );
  await pool.query(
    "INSERT INTO units_of_measure (id, tenant_id, code, name, precision) VALUES ($1, $2, 'EA', 'Each', 0)",
    [unitId, tenantId],
  );
  await pool.query(
    "INSERT INTO products (id, tenant_id, sku, name, base_unit_id, allow_decimal_quantity) VALUES ($1, $5, 'RET-SELL', 'Sellable Return Product', $6, false), ($2, $5, 'RET-DMG', 'Damaged Return Product', $6, false), ($3, $5, 'RET-DUP', 'Duplicate Return Product', $6, false), ($4, $5, 'RET-CRD', 'Credit Return Product', $6, false), ($7, $5, 'RET-RBK', 'Rollback Return Product', $6, false)",
    [sellableProductId, damagedProductId, duplicateProductId, creditProductId, tenantId, unitId, rollbackProductId],
  );
  await pool.query(
    "INSERT INTO products (id, tenant_id, sku, name, base_unit_id, allow_decimal_quantity) VALUES ($1, $4, 'RET-CONC', 'Concurrent Return Product', $5, false), ($2, $4, 'RET-DRAW', 'Cash Drawer Return Product', $5, false), ($3, $4, 'RET-LOW', 'Low Drawer Return Product', $5, false)",
    [concurrentProductId, drawerProductId, lowDrawerProductId, tenantId, unitId],
  );
  await pool.query(
    "INSERT INTO inventory_balances (tenant_id, branch_id, product_id, quantity, damaged_quantity) VALUES ($1, $2, $3, '0.000', '0.000'), ($1, $2, $4, '0.000', '0.000'), ($1, $2, $5, '0.000', '0.000'), ($1, $2, $6, '0.000', '0.000'), ($1, $2, $7, '0.000', '0.000'), ($1, $2, $8, '0.000', '0.000'), ($1, $2, $9, '0.000', '0.000'), ($1, $2, $10, '0.000', '0.000')",
    [tenantId, branchId, sellableProductId, damagedProductId, duplicateProductId, creditProductId, rollbackProductId, concurrentProductId, drawerProductId, lowDrawerProductId],
  );
  await pool.query(
    "INSERT INTO customers (id, tenant_id, name, credit_limit, allow_credit) VALUES ($1, $2, 'Credit Return Test Customer', '1000.00', true)",
    [customerId, tenantId],
  );

  await pool.query(
    "INSERT INTO sales (id, tenant_id, branch_id, receipt_number, status, subtotal, discount_total, tax_total, grand_total, paid_total, balance_due, change_given) VALUES ($1, $2, $3, 'RET-MIXED-001', 'completed', '500.00', '0.00', '0.00', '500.00', '500.00', '0.00', '0.00'), ($4, $2, $3, 'RET-CREDIT-001', 'completed', '100.00', '0.00', '0.00', '100.00', '60.00', '40.00', '0.00'), ($5, $2, $3, 'RET-ROLLBACK-001', 'completed', '100.00', '0.00', '0.00', '100.00', '100.00', '0.00', '0.00')",
    [mixedSaleId, tenantId, branchId, creditSaleId, rollbackSaleId],
  );
  await pool.query(
    "UPDATE sales SET customer_id = $1 WHERE id = $2",
    [customerId, creditSaleId],
  );
  await pool.query(
    "INSERT INTO cashier_shifts (id, tenant_id, branch_id, cashier_user_id, status, opening_float, cash_sales_total, cash_refunds_total, paid_outs_total, expected_cash) VALUES ($1, $2, $3, $4, 'closed', '100.00', '200.00', '10.00', '20.00', '270.00')",
    [refundShiftId, tenantId, branchId, ownerDbId],
  );
  await pool.query(
    "INSERT INTO sales (id, tenant_id, branch_id, shift_id, cashier_user_id, receipt_number, status, subtotal, discount_total, tax_total, grand_total, paid_total, balance_due, change_given) VALUES ($1, $2, $3, NULL, $4, 'RET-CONCURRENT-001', 'completed', '100.00', '0.00', '0.00', '100.00', '100.00', '0.00', '0.00'), ($5, $2, $3, $6, $4, 'RET-DRAWER-001', 'completed', '30.00', '0.00', '0.00', '30.00', '30.00', '0.00', '0.00')",
    [concurrentSaleId, tenantId, branchId, ownerDbId, drawerSaleId, refundShiftId],
  );
  await pool.query(
    "INSERT INTO sale_items (id, tenant_id, sale_id, product_id, unit_id, product_name, unit_name, quantity, base_quantity, unit_price, cost_snapshot, discount, tax_amount, line_total) VALUES ($1, $2, $3, $4, $5, 'Concurrent Return Product', 'Each', '1.000', '1.000', '100.00', '50.00', '0.00', '0.00', '100.00'), ($6, $2, $7, $8, $5, 'Cash Drawer Return Product', 'Each', '1.000', '1.000', '30.00', '15.00', '0.00', '0.00', '30.00')",
    [concurrentItemId, tenantId, concurrentSaleId, concurrentProductId, unitId, drawerItemId, drawerSaleId, drawerProductId],
  );
  await pool.query(
    "INSERT INTO sale_items (id, tenant_id, sale_id, product_id, unit_id, product_name, unit_name, quantity, base_quantity, unit_price, cost_snapshot, discount, tax_amount, line_total) VALUES ($1, $2, $3, $4, $5, 'Sellable Return Product', 'Each', '2.000', '2.000', '100.00', '50.00', '0.00', '0.00', '200.00'), ($6, $2, $3, $7, $5, 'Damaged Return Product', 'Each', '2.000', '2.000', '100.00', '50.00', '0.00', '0.00', '200.00'), ($8, $2, $3, $9, $5, 'Duplicate Return Product', 'Each', '1.000', '1.000', '100.00', '50.00', '0.00', '0.00', '100.00'), ($10, $2, $11, $12, $5, 'Credit Return Product', 'Each', '1.000', '1.000', '100.00', '50.00', '0.00', '0.00', '100.00'), ($13, $2, $14, $15, $5, 'Rollback Return Product', 'Each', '1.000', '1.000', '100.00', '50.00', '0.00', '0.00', '100.00')",
    [sellableItemId, tenantId, mixedSaleId, sellableProductId, unitId, damagedItemId, damagedProductId, duplicateItemId, duplicateProductId, creditItemId, creditSaleId, creditProductId, rollbackItemId, rollbackSaleId, rollbackProductId],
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
    await pool.query('DELETE FROM payments WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM returns WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM stock_movements WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM sale_items WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM sales WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM cashier_shifts WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM inventory_balances WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM customers WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM products WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM units_of_measure WHERE id = $1', [unitId]);
    await pool.query('DELETE FROM tenant_users WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM branches WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM tenants WHERE id = $1', [tenantId]);
    await pool.query('DELETE FROM users WHERE uid = $1', [ownerUid]);
    await pool.end();
  }
  if (originalFetch) globalThis.fetch = originalFetch;
});

async function processReturn(saleId: string, items: Array<{ saleItemId: string; quantity: string; condition?: string }>, refundMethod = 'cash') {
  return fetch(`${baseUrl}/sales/${saleId}/returns`, {
    method: 'POST',
    headers: {
      authorization: 'Bearer sales-return-owner-token',
      'content-type': 'application/json',
      'x-tenant-id': tenantId,
    },
    body: JSON.stringify({ reason: 'Phase 4 sales return integration test', refundMethod, items }),
  });
}

test('sellable and damaged returns update stock, refunds, sale status, ledger and audit exactly once', async () => {
  const response = await processReturn(mixedSaleId, [
    { saleItemId: sellableItemId, quantity: '1', condition: 'sellable' },
    { saleItemId: damagedItemId, quantity: '1', condition: 'damaged' },
    { saleItemId: duplicateItemId, quantity: '1', condition: 'sellable' },
  ]);
  assert.equal(response.status, 201);
  const body = await response.json() as { data: { id: string; refundAmount: string; returnItemsTotal: string; creditSettled: string } };
  const returnId = body.data.id;
  assert.equal(Number(body.data.refundAmount), 300);
  assert.equal(Number(body.data.returnItemsTotal), 300);
  assert.equal(Number(body.data.creditSettled), 0);

  const balances = await pool.query(
    'SELECT product_id, quantity, damaged_quantity FROM inventory_balances WHERE tenant_id = $1 ORDER BY product_id',
    [tenantId],
  );
  const byProduct = new Map(balances.rows.map((row: { product_id: string; quantity: string; damaged_quantity: string }) => [row.product_id, row]));
  assert.equal(Number(byProduct.get(sellableProductId)?.quantity), 1, 'sellable goods must return to available stock');
  assert.equal(Number(byProduct.get(sellableProductId)?.damaged_quantity), 0);
  assert.equal(Number(byProduct.get(damagedProductId)?.quantity), 0, 'damaged goods must not increase sellable stock');
  assert.equal(Number(byProduct.get(damagedProductId)?.damaged_quantity), 1, 'damaged goods must be quarantined');
  assert.equal(Number(byProduct.get(duplicateProductId)?.quantity), 1);

  const movementRows = await pool.query(
    'SELECT movement_type, quantity_delta FROM stock_movements WHERE tenant_id = $1 AND source_type = \'return\' AND source_id = $2 ORDER BY movement_type',
    [tenantId, returnId],
  );
  assert.deepEqual(movementRows.rows.map((row: { movement_type: string }) => row.movement_type).sort(), ['return_damaged', 'return_sellable', 'return_sellable']);
  assert.deepEqual(movementRows.rows.map((row: { quantity_delta: string }) => Number(row.quantity_delta)).sort((a: number, b: number) => a - b), [0, 1, 1]);

  const refund = await pool.query(
    "SELECT method, amount, status, payment_type, provider_reference FROM payments WHERE tenant_id = $1 AND sale_id = $2 AND payment_type = 'refund'",
    [tenantId, mixedSaleId],
  );
  assert.equal(refund.rows.length, 1);
  assert.equal(refund.rows[0].method, 'cash');
  assert.equal(Number(refund.rows[0].amount), 300);
  assert.equal(refund.rows[0].status, 'refunded');
  assert.equal(refund.rows[0].provider_reference, body.data.id ? (await pool.query('SELECT return_number FROM returns WHERE id = $1', [returnId])).rows[0].return_number : null);

  const sale = await pool.query('SELECT status, balance_due FROM sales WHERE id = $1', [mixedSaleId]);
  assert.equal(sale.rows[0].status, 'partially_returned');
  assert.equal(Number(sale.rows[0].balance_due), 0);

  const audit = await pool.query(
    "SELECT action FROM audit_logs WHERE tenant_id = $1 AND entity_type = 'return' AND entity_id = $2",
    [tenantId, returnId],
  );
  assert.deepEqual(audit.rows.map((row: { action: string }) => row.action), ['RETURN_PROCESSED']);

  const duplicate = await processReturn(mixedSaleId, [
    { saleItemId: duplicateItemId, quantity: '1', condition: 'sellable' },
  ]);
  assert.equal(duplicate.status, 422, 'a fully returned sale line must not be returned a second time');
});

test('return offsets unpaid customer credit before recording the remaining refund', async () => {
  const response = await processReturn(creditSaleId, [
    { saleItemId: creditItemId, quantity: '1', condition: 'sellable' },
  ], 'credit_note');
  assert.equal(response.status, 201);
  const body = await response.json() as { data: { id: string; refundAmount: string; creditSettled: string } };
  assert.equal(Number(body.data.creditSettled), 40);
  assert.equal(Number(body.data.refundAmount), 60);

  const sale = await pool.query('SELECT status, balance_due FROM sales WHERE id = $1', [creditSaleId]);
  assert.equal(sale.rows[0].status, 'returned');
  assert.equal(Number(sale.rows[0].balance_due), 0);

  const payment = await pool.query(
    "SELECT method, amount, payment_type, status FROM payments WHERE tenant_id = $1 AND sale_id = $2 AND payment_type = 'refund'",
    [tenantId, creditSaleId],
  );
  assert.equal(payment.rows.length, 1);
  assert.equal(payment.rows[0].method, 'credit_note');
  assert.equal(Number(payment.rows[0].amount), 60);
  assert.equal(payment.rows[0].status, 'refunded');
});

test('audit failure rolls back the return, refund, returned quantity, stock and ledger together', async () => {
  const before = await pool.query(
    'SELECT quantity, damaged_quantity FROM inventory_balances WHERE tenant_id = $1 AND branch_id = $2 AND product_id = $3',
    [tenantId, branchId, rollbackProductId],
  );
  await pool.query("CREATE OR REPLACE FUNCTION reject_sales_return_audit() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN IF NEW.action = ''RETURN_PROCESSED'' THEN RAISE EXCEPTION ''intentional sales return audit failure''; END IF; RETURN NEW; END;'");
  await pool.query('CREATE TRIGGER reject_sales_return_audit_trigger BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION reject_sales_return_audit()');
  try {
    const failed = await processReturn(rollbackSaleId, [
      { saleItemId: rollbackItemId, quantity: '1', condition: 'sellable' },
    ]);
    assert.equal(failed.status, 500);

    const afterBalance = await pool.query(
      'SELECT quantity, damaged_quantity FROM inventory_balances WHERE tenant_id = $1 AND branch_id = $2 AND product_id = $3',
      [tenantId, branchId, rollbackProductId],
    );
    assert.deepEqual(afterBalance.rows, before.rows);
    const returnedQty = await pool.query('SELECT returned_qty FROM sale_items WHERE id = $1', [rollbackItemId]);
    assert.equal(Number(returnedQty.rows[0].returned_qty), 0);
    const returnCount = await pool.query('SELECT COUNT(*)::int AS count FROM returns WHERE original_sale_id = $1', [rollbackSaleId]);
    assert.equal(returnCount.rows[0].count, 0);
    const refundCount = await pool.query("SELECT COUNT(*)::int AS count FROM payments WHERE sale_id = $1 AND payment_type = 'refund'", [rollbackSaleId]);
    assert.equal(refundCount.rows[0].count, 0);
    const movementCount = await pool.query("SELECT COUNT(*)::int AS count FROM stock_movements WHERE source_type = 'return' AND product_id = $1", [rollbackProductId]);
    assert.equal(movementCount.rows[0].count, 0);
    const sale = await pool.query('SELECT status FROM sales WHERE id = $1', [rollbackSaleId]);
    assert.equal(sale.rows[0].status, 'completed');
  } finally {
    await pool.query('DROP TRIGGER IF EXISTS reject_sales_return_audit_trigger ON audit_logs');
    await pool.query('DROP FUNCTION IF EXISTS reject_sales_return_audit()');
  }
});

test('concurrent attempts to return the same remaining quantity serialize and only one succeeds', async () => {
  const attempts = await Promise.all([
    processReturn(concurrentSaleId, [{ saleItemId: concurrentItemId, quantity: '1', condition: 'sellable' }], 'credit_note'),
    processReturn(concurrentSaleId, [{ saleItemId: concurrentItemId, quantity: '1', condition: 'sellable' }], 'credit_note'),
  ]);
  assert.deepEqual(attempts.map((r) => r.status).sort((a, b) => a - b), [201, 422]);
  const returned = await pool.query('SELECT returned_qty FROM sale_items WHERE id = $1', [concurrentItemId]);
  assert.equal(Number(returned.rows[0].returned_qty), 1);
  const returnCount = await pool.query('SELECT COUNT(*)::int AS count FROM returns WHERE original_sale_id = $1', [concurrentSaleId]);
  assert.equal(returnCount.rows[0].count, 1);
  const refundCount = await pool.query("SELECT COUNT(*)::int AS count FROM payments WHERE sale_id = $1 AND payment_type = 'refund'", [concurrentSaleId]);
  assert.equal(refundCount.rows[0].count, 1);
  const stock = await pool.query('SELECT quantity FROM inventory_balances WHERE tenant_id = $1 AND branch_id = $2 AND product_id = $3', [tenantId, branchId, concurrentProductId]);
  assert.equal(Number(stock.rows[0].quantity), 1);
});

test('cash refund reconciles shift totals and expected drawer cash exactly', async () => {
  await pool.query("UPDATE cashier_shifts SET status = 'open' WHERE id = $1", [refundShiftId]);
  const response = await processReturn(drawerSaleId, [{ saleItemId: drawerItemId, quantity: '1', condition: 'sellable' }], 'cash');
  assert.equal(response.status, 201);
  const shift = await pool.query('SELECT opening_float, cash_sales_total, cash_refunds_total, paid_outs_total, expected_cash FROM cashier_shifts WHERE id = $1', [refundShiftId]);
  assert.equal(Number(shift.rows[0].opening_float), 100);
  assert.equal(Number(shift.rows[0].cash_sales_total), 200);
  assert.equal(Number(shift.rows[0].cash_refunds_total), 40);
  assert.equal(Number(shift.rows[0].paid_outs_total), 20);
  assert.equal(Number(shift.rows[0].expected_cash), 240);
});

test('cash refund is rejected when drawer funds are insufficient and leaves no partial return', async () => {
  await pool.query("UPDATE cashier_shifts SET status = 'closed' WHERE id = $1", [refundShiftId]);
  await pool.query(
    "INSERT INTO cashier_shifts (id, tenant_id, branch_id, cashier_user_id, status, opening_float, cash_sales_total, cash_refunds_total, paid_outs_total, expected_cash) VALUES ($1, $2, $3, $4, 'open', '10.00', '10.00', '0.00', '0.00', '20.00')",
    [lowCashShiftId, tenantId, branchId, ownerDbId],
  );
  await pool.query(
    "INSERT INTO sales (id, tenant_id, branch_id, shift_id, cashier_user_id, receipt_number, status, subtotal, discount_total, tax_total, grand_total, paid_total, balance_due, change_given) VALUES ($1, $2, $3, $4, $5, 'RET-LOW-DRAWER-001', 'completed', '50.00', '0.00', '0.00', '50.00', '50.00', '0.00', '0.00')",
    [lowDrawerSaleId, tenantId, branchId, lowCashShiftId, ownerDbId],
  );
  await pool.query(
    "INSERT INTO sale_items (id, tenant_id, sale_id, product_id, unit_id, product_name, unit_name, quantity, base_quantity, unit_price, cost_snapshot, discount, tax_amount, line_total) VALUES ($1, $2, $3, $4, $5, 'Low Drawer Return Product', 'Each', '1.000', '1.000', '50.00', '25.00', '0.00', '0.00', '50.00')",
    [lowDrawerItemId, tenantId, lowDrawerSaleId, lowDrawerProductId, unitId],
  );
  const response = await processReturn(lowDrawerSaleId, [{ saleItemId: lowDrawerItemId, quantity: '1', condition: 'sellable' }], 'cash');
  assert.equal(response.status, 422);
  const item = await pool.query('SELECT returned_qty FROM sale_items WHERE id = $1', [lowDrawerItemId]);
  assert.equal(Number(item.rows[0].returned_qty), 0);
  const returnCount = await pool.query('SELECT COUNT(*)::int AS count FROM returns WHERE original_sale_id = $1', [lowDrawerSaleId]);
  assert.equal(returnCount.rows[0].count, 0);
  const paymentCount = await pool.query("SELECT COUNT(*)::int AS count FROM payments WHERE sale_id = $1 AND payment_type = 'refund'", [lowDrawerSaleId]);
  assert.equal(paymentCount.rows[0].count, 0);
  const shift = await pool.query('SELECT cash_refunds_total, expected_cash FROM cashier_shifts WHERE id = $1', [lowCashShiftId]);
  assert.equal(Number(shift.rows[0].cash_refunds_total), 0);
  assert.equal(Number(shift.rows[0].expected_cash), 20);
});


test('M-Pesa and bank-transfer refunds are recorded without changing cash drawer totals', async () => {
  const cases = [
    {
      saleId: 'a6777777-6777-4777-8777-777777777777',
      itemId: 'e6777777-6777-4777-8777-777777777777',
      receipt: 'RET-MPESA-REFUND-001',
      tender: 'mpesa',
      refund: 'mpesa',
    },
    {
      saleId: 'a6888888-6888-4888-8888-888888888888',
      itemId: 'e6888888-6888-4888-8888-888888888888',
      receipt: 'RET-BANK-REFUND-001',
      tender: 'bank_transfer',
      refund: 'bank_transfer',
    },
  ];
  const beforeShift = await pool.query(
    'SELECT opening_float, cash_sales_total, cash_refunds_total, paid_outs_total, expected_cash FROM cashier_shifts WHERE id = $1',
    [refundShiftId],
  );

  for (const entry of cases) {
    await pool.query(
      "INSERT INTO sales (id, tenant_id, branch_id, receipt_number, status, subtotal, discount_total, tax_total, grand_total, paid_total, balance_due, change_given) VALUES ($1, $2, $3, $4, 'completed', '100.00', '0.00', '0.00', '100.00', '100.00', '0.00', '0.00')",
      [entry.saleId, tenantId, branchId, entry.receipt],
    );
    await pool.query(
      "INSERT INTO sale_items (id, tenant_id, sale_id, product_id, unit_id, product_name, unit_name, quantity, base_quantity, unit_price, cost_snapshot, discount, tax_amount, line_total) VALUES ($1, $2, $3, $4, $5, 'Refund Tender Test Product', 'Each', '1.000', '1.000', '100.00', '50.00', '0.00', '0.00', '100.00')",
      [entry.itemId, tenantId, entry.saleId, sellableProductId, unitId],
    );
    await pool.query(
      "INSERT INTO payments (tenant_id, sale_id, method, amount, status, payment_type, created_by) VALUES ($1, $2, $3, '100.00', 'settled', 'sale_payment', $4)",
      [tenantId, entry.saleId, entry.tender, ownerDbId],
    );

    const response = await processReturn(entry.saleId, [
      { saleItemId: entry.itemId, quantity: '1', condition: 'sellable' },
    ], entry.refund);
    assert.equal(response.status, 201);
    const body = await response.json() as { data: { refundAmount: string } };
    assert.equal(Number(body.data.refundAmount), 100);

    const refund = await pool.query(
      "SELECT method, amount, status, payment_type FROM payments WHERE tenant_id = $1 AND sale_id = $2 AND payment_type = 'refund'",
      [tenantId, entry.saleId],
    );
    assert.equal(refund.rows.length, 1);
    assert.equal(refund.rows[0].method, entry.refund);
    assert.equal(Number(refund.rows[0].amount), 100);
    assert.equal(refund.rows[0].status, 'refunded');
  }

  const afterShift = await pool.query(
    'SELECT opening_float, cash_sales_total, cash_refunds_total, paid_outs_total, expected_cash FROM cashier_shifts WHERE id = $1',
    [refundShiftId],
  );
  assert.deepEqual(afterShift.rows, beforeShift.rows);
});
