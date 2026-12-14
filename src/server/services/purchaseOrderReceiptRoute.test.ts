import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createServer, type Server } from 'node:http';
import { Pool } from 'pg';

const databaseUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
if (!databaseUrl) throw new Error('TEST_DATABASE_URL must point to an isolated PostgreSQL test database.');

process.env.DATABASE_URL = databaseUrl;
process.env.DATABASE_SSL = 'false';
process.env.SUPABASE_URL = 'https://purchase-receipt-test.supabase.co';
process.env.SUPABASE_ANON_KEY = 'purchase-receipt-test-anon-key';

const tenantId = 'a9111111-9111-4111-8111-111111111111';
const branchId = 'b9111111-9111-4111-8111-111111111111';
const unitId = 'c9111111-9111-4111-8111-111111111111';
const productId = 'd9111111-9111-4111-8111-111111111111';
const supplierId = 'e9111111-9111-4111-8111-111111111111';
const ownerUid = 'f9111111-9111-4111-8111-111111111111';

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
    if (url.hostname === 'purchase-receipt-test.supabase.co' && url.pathname.endsWith('/auth/v1/user')) {
      return new Response(JSON.stringify({
        id: ownerUid,
        email: 'owner@purchase-receipt.test',
        user_metadata: { full_name: 'Purchase Receipt Test Owner' },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return originalFetch(input, init);
  }) as typeof globalThis.fetch;

  await pool.query(
    "INSERT INTO tenants (id, name, slug, allow_negative_stock, tax_rate, enable_shifts) VALUES ($1, 'Purchase Receipt Test', 'purchase-receipt-test', false, '0.00', false)",
    [tenantId],
  );
  await pool.query(
    "INSERT INTO branches (id, tenant_id, name, code) VALUES ($1, $2, 'Purchase Receipt Test Branch', 'PRT1')",
    [branchId, tenantId],
  );
  const owner = await pool.query(
    "INSERT INTO users (uid, email, full_name) VALUES ($1, 'owner@purchase-receipt.test', 'Purchase Receipt Test Owner') RETURNING id",
    [ownerUid],
  );
  ownerDbId = owner.rows[0].id;
  await pool.query(
    "INSERT INTO tenant_users (tenant_id, user_id, email, display_name, role, permissions, status) VALUES ($1, $2, 'owner@purchase-receipt.test', 'Purchase Receipt Test Owner', 'owner', '[]'::jsonb, 'active')",
    [tenantId, ownerDbId],
  );
  await pool.query(
    "INSERT INTO units_of_measure (id, tenant_id, code, name, precision) VALUES ($1, $2, 'EA', 'Each', 0)",
    [unitId, tenantId],
  );
  await pool.query(
    "INSERT INTO products (id, tenant_id, sku, name, base_unit_id, selling_price, purchase_cost, taxable, allow_decimal_quantity) VALUES ($1, $2, 'PR-TEST-001', 'Purchase Receipt Test Product', $3, '30.00', '20.00', false, false)",
    [productId, tenantId, unitId],
  );
  await pool.query(
    "INSERT INTO product_units (tenant_id, product_id, unit_id, base_factor, selling_price, is_default_purchase_unit) VALUES ($1, $2, $3, '1.000', '30.00', true)",
    [tenantId, productId, unitId],
  );
  await pool.query(
    "INSERT INTO suppliers (id, tenant_id, name) VALUES ($1, $2, 'Purchase Receipt Test Supplier')",
    [supplierId, tenantId],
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
    await pool.query('DELETE FROM goods_receipt_items WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM goods_receipts WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM supplier_payments WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM purchase_order_items WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM purchase_orders WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM stock_movements WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM inventory_balances WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM product_units WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM products WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM suppliers WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM units_of_measure WHERE id = $1', [unitId]);
    await pool.query('DELETE FROM tenant_users WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM branches WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM tenants WHERE id = $1', [tenantId]);
    await pool.query('DELETE FROM users WHERE uid = $1', [ownerUid]);
    await pool.end();
  }
  if (originalFetch) globalThis.fetch = originalFetch;
});

const authHeaders = {
  authorization: 'Bearer purchase-receipt-owner-token',
  'content-type': 'application/json',
  'x-tenant-id': tenantId,
};

async function createPurchaseOrder(quantity: string) {
  const response = await fetch(`${baseUrl}/purchase-orders`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({
      branchId,
      supplierId,
      items: [{ productId, unitId, orderedQty: quantity, unitCost: '20.00' }],
    }),
  });
  assert.equal(response.status, 201);
  const body = await response.json() as { data: { id: string; totalAmount: string } };
  const item = await pool.query('SELECT id FROM purchase_order_items WHERE purchase_order_id = $1', [body.data.id]);
  return { id: body.data.id, itemId: item.rows[0].id, totalAmount: Number(body.data.totalAmount) };
}

async function receive(purchaseOrderId: string, poItemId: string, acceptedQty: string, rejectedQty = '0') {
  return fetch(`${baseUrl}/purchase-orders/${purchaseOrderId}/receipts`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({
      items: [{ poItemId, acceptedQty, rejectedQty }],
    }),
  });
}

test('partial and final goods receipts update stock, PO balances, receipt ledger and status correctly', async () => {
  const po = await createPurchaseOrder('10');
  assert.equal(po.totalAmount, 200);

  const partial = await receive(po.id, po.itemId, '4', '1');
  assert.equal(partial.status, 201);
  const partialState = await pool.query(
    `SELECT po.status, po.received_amount, poi.received_qty, ib.quantity
     FROM purchase_orders po
     JOIN purchase_order_items poi ON poi.purchase_order_id = po.id
     JOIN inventory_balances ib ON ib.tenant_id = po.tenant_id AND ib.branch_id = po.branch_id AND ib.product_id = poi.product_id
     WHERE po.id = $1`,
    [po.id],
  );
  assert.equal(partialState.rows[0].status, 'partial');
  assert.equal(Number(partialState.rows[0].received_amount), 80);
  assert.equal(Number(partialState.rows[0].received_qty), 4);
  assert.equal(Number(partialState.rows[0].quantity), 4);

  const final = await receive(po.id, po.itemId, '6');
  assert.equal(final.status, 201);
  const finalState = await pool.query(
    `SELECT po.status, po.received_amount, poi.received_qty, ib.quantity
     FROM purchase_orders po
     JOIN purchase_order_items poi ON poi.purchase_order_id = po.id
     JOIN inventory_balances ib ON ib.tenant_id = po.tenant_id AND ib.branch_id = po.branch_id AND ib.product_id = poi.product_id
     WHERE po.id = $1`,
    [po.id],
  );
  assert.equal(finalState.rows[0].status, 'received');
  assert.equal(Number(finalState.rows[0].received_amount), 200);
  assert.equal(Number(finalState.rows[0].received_qty), 10);
  assert.equal(Number(finalState.rows[0].quantity), 10);

  const receiptCount = await pool.query('SELECT COUNT(*)::int AS count FROM goods_receipts WHERE purchase_order_id = $1', [po.id]);
  const movementCount = await pool.query("SELECT COUNT(*)::int AS count FROM stock_movements WHERE source_type = 'goods_receipt' AND product_id = $1", [productId]);
  assert.equal(receiptCount.rows[0].count, 2);
  assert.equal(movementCount.rows[0].count, 2);

  const closed = await receive(po.id, po.itemId, '1');
  assert.equal(closed.status, 409);
});

test('over-receiving a purchase-order line rolls back the receipt and stock changes', async () => {
  const po = await createPurchaseOrder('2');
  const beforeBalance = await pool.query('SELECT quantity FROM inventory_balances WHERE tenant_id = $1 AND branch_id = $2 AND product_id = $3', [tenantId, branchId, productId]);
  const response = await receive(po.id, po.itemId, '3');
  assert.equal(response.status, 422);

  const receipts = await pool.query('SELECT COUNT(*)::int AS count FROM goods_receipts WHERE purchase_order_id = $1', [po.id]);
  const item = await pool.query('SELECT received_qty FROM purchase_order_items WHERE id = $1', [po.itemId]);
  const balance = await pool.query('SELECT quantity FROM inventory_balances WHERE tenant_id = $1 AND branch_id = $2 AND product_id = $3', [tenantId, branchId, productId]);
  assert.equal(receipts.rows[0].count, 0);
  assert.equal(Number(item.rows[0].received_qty), 0);
  assert.deepEqual(balance.rows, beforeBalance.rows);
});

test('goods-receipt audit failure rolls back GRN, PO quantities, stock and stock ledger together', async () => {
  const po = await createPurchaseOrder('2');
  const beforeBalance = await pool.query('SELECT quantity FROM inventory_balances WHERE tenant_id = $1 AND branch_id = $2 AND product_id = $3', [tenantId, branchId, productId]);
  const beforeMovements = await pool.query("SELECT COUNT(*)::int AS count FROM stock_movements WHERE source_type = 'goods_receipt' AND product_id = $1", [productId]);
  await pool.query("CREATE OR REPLACE FUNCTION reject_goods_receipt_audit() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN IF NEW.action = ''GOODS_RECEIPT_POSTED'' THEN RAISE EXCEPTION ''intentional goods receipt audit failure''; END IF; RETURN NEW; END;'");
  await pool.query('CREATE TRIGGER reject_goods_receipt_audit_trigger BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION reject_goods_receipt_audit()');
  try {
    const response = await receive(po.id, po.itemId, '1');
    assert.equal(response.status, 500);

    const receipts = await pool.query('SELECT COUNT(*)::int AS count FROM goods_receipts WHERE purchase_order_id = $1', [po.id]);
    const item = await pool.query('SELECT received_qty FROM purchase_order_items WHERE id = $1', [po.itemId]);
    const order = await pool.query('SELECT status, received_amount FROM purchase_orders WHERE id = $1', [po.id]);
    const balance = await pool.query('SELECT quantity FROM inventory_balances WHERE tenant_id = $1 AND branch_id = $2 AND product_id = $3', [tenantId, branchId, productId]);
    const movements = await pool.query("SELECT COUNT(*)::int AS count FROM stock_movements WHERE source_type = 'goods_receipt' AND product_id = $1", [productId]);
    assert.equal(receipts.rows[0].count, 0);
    assert.equal(Number(item.rows[0].received_qty), 0);
    assert.equal(order.rows[0].status, 'open');
    assert.equal(Number(order.rows[0].received_amount), 0);
    assert.deepEqual(balance.rows, beforeBalance.rows);
    assert.equal(movements.rows[0].count, beforeMovements.rows[0].count);
  } finally {
    await pool.query('DROP TRIGGER IF EXISTS reject_goods_receipt_audit_trigger ON audit_logs');
    await pool.query('DROP FUNCTION IF EXISTS reject_goods_receipt_audit()');
  }
});


test('direct purchase posts stock, GRN, supplier payment and cost update atomically', async () => {
  const beforeBalance = await pool.query('SELECT quantity FROM inventory_balances WHERE tenant_id = $1 AND branch_id = $2 AND product_id = $3', [tenantId, branchId, productId]);
  const response = await fetch(`${baseUrl}/purchases`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({
      branchId,
      supplierId,
      invoiceNumber: 'DIRECT-INV-001',
      paymentStatus: 'partial',
      paidAmount: '40.00',
      paymentMethod: 'cash',
      paymentReference: 'CASH-DIRECT-001',
      updateProductCost: true,
      items: [{ productId, unitId, quantity: '5', unitCost: '20.00' }],
    }),
  });
  assert.equal(response.status, 201);
  const body = await response.json() as { data: { purchase: { id: string; status: string; totalAmount: string; receivedAmount: string; paidAmount: string }; receipt: { id: string } } };
  assert.equal(body.data.purchase.status, 'received');
  assert.equal(Number(body.data.purchase.totalAmount), 100);
  assert.equal(Number(body.data.purchase.receivedAmount), 100);
  assert.equal(Number(body.data.purchase.paidAmount), 40);

  const balance = await pool.query('SELECT quantity FROM inventory_balances WHERE tenant_id = $1 AND branch_id = $2 AND product_id = $3', [tenantId, branchId, productId]);
  assert.equal(Number(balance.rows[0].quantity) - Number(beforeBalance.rows[0].quantity), 5);
  const supplierPayment = await pool.query('SELECT amount, method, reference, purchase_order_id FROM supplier_payments WHERE tenant_id = $1 AND purchase_order_id = $2', [tenantId, body.data.purchase.id]);
  assert.equal(supplierPayment.rows.length, 1);
  assert.equal(Number(supplierPayment.rows[0].amount), 40);
  assert.equal(supplierPayment.rows[0].method, 'cash');
  assert.equal(supplierPayment.rows[0].reference, 'CASH-DIRECT-001');

  const cost = await pool.query('SELECT purchase_cost FROM products WHERE id = $1', [productId]);
  assert.equal(Number(cost.rows[0].purchase_cost), 20);
  const receiptItems = await pool.query('SELECT accepted_qty FROM goods_receipt_items WHERE goods_receipt_id = $1', [body.data.receipt.id]);
  assert.equal(receiptItems.rows.length, 1);
  assert.equal(Number(receiptItems.rows[0].accepted_qty), 5);
});

test('invalid direct-purchase partial payment is rejected without creating purchase or stock', async () => {
  const beforeBalance = await pool.query('SELECT quantity FROM inventory_balances WHERE tenant_id = $1 AND branch_id = $2 AND product_id = $3', [tenantId, branchId, productId]);
  const beforePurchases = await pool.query('SELECT COUNT(*)::int AS count FROM purchase_orders WHERE tenant_id = $1', [tenantId]);
  const response = await fetch(`${baseUrl}/purchases`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({
      branchId, supplierId, paymentStatus: 'partial', paidAmount: '999.00',
      items: [{ productId, unitId, quantity: '2', unitCost: '20.00' }],
    }),
  });
  assert.equal(response.status, 422);
  const afterBalance = await pool.query('SELECT quantity FROM inventory_balances WHERE tenant_id = $1 AND branch_id = $2 AND product_id = $3', [tenantId, branchId, productId]);
  const afterPurchases = await pool.query('SELECT COUNT(*)::int AS count FROM purchase_orders WHERE tenant_id = $1', [tenantId]);
  assert.deepEqual(afterBalance.rows, beforeBalance.rows);
  assert.equal(afterPurchases.rows[0].count, beforePurchases.rows[0].count);
});

test('direct-purchase audit failure rolls back purchase, GRN, supplier payment and stock', async () => {
  const beforeBalance = await pool.query('SELECT quantity FROM inventory_balances WHERE tenant_id = $1 AND branch_id = $2 AND product_id = $3', [tenantId, branchId, productId]);
  const beforePurchases = await pool.query('SELECT COUNT(*)::int AS count FROM purchase_orders WHERE tenant_id = $1', [tenantId]);
  const beforeReceipts = await pool.query('SELECT COUNT(*)::int AS count FROM goods_receipts WHERE tenant_id = $1', [tenantId]);
  const beforePayments = await pool.query('SELECT COUNT(*)::int AS count FROM supplier_payments WHERE tenant_id = $1', [tenantId]);
  await pool.query("CREATE OR REPLACE FUNCTION reject_direct_purchase_audit() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN IF NEW.action = ''DIRECT_PURCHASE_RECORDED'' THEN RAISE EXCEPTION ''intentional direct purchase audit failure''; END IF; RETURN NEW; END;'");
  await pool.query('CREATE TRIGGER reject_direct_purchase_audit_trigger BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION reject_direct_purchase_audit()');
  try {
    const response = await fetch(`${baseUrl}/purchases`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        branchId, supplierId, paymentStatus: 'paid', paymentMethod: 'bank_transfer',
        items: [{ productId, unitId, quantity: '2', unitCost: '20.00' }],
      }),
    });
    assert.equal(response.status, 500);
    const afterBalance = await pool.query('SELECT quantity FROM inventory_balances WHERE tenant_id = $1 AND branch_id = $2 AND product_id = $3', [tenantId, branchId, productId]);
    const afterPurchases = await pool.query('SELECT COUNT(*)::int AS count FROM purchase_orders WHERE tenant_id = $1', [tenantId]);
    const afterReceipts = await pool.query('SELECT COUNT(*)::int AS count FROM goods_receipts WHERE tenant_id = $1', [tenantId]);
    const afterPayments = await pool.query('SELECT COUNT(*)::int AS count FROM supplier_payments WHERE tenant_id = $1', [tenantId]);
    assert.deepEqual(afterBalance.rows, beforeBalance.rows);
    assert.equal(afterPurchases.rows[0].count, beforePurchases.rows[0].count);
    assert.equal(afterReceipts.rows[0].count, beforeReceipts.rows[0].count);
    assert.equal(afterPayments.rows[0].count, beforePayments.rows[0].count);
  } finally {
    await pool.query('DROP TRIGGER IF EXISTS reject_direct_purchase_audit_trigger ON audit_logs');
    await pool.query('DROP FUNCTION IF EXISTS reject_direct_purchase_audit()');
  }
});
