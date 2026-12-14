import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createServer, type Server } from 'node:http';
import { Pool } from 'pg';

const databaseUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
if (!databaseUrl) throw new Error('TEST_DATABASE_URL must point to an isolated PostgreSQL test database.');

process.env.DATABASE_URL = databaseUrl;
process.env.DATABASE_SSL = 'false';
process.env.SUPABASE_URL = 'https://reports-integrity-test.supabase.co';
process.env.SUPABASE_ANON_KEY = 'reports-integrity-test-anon-key';

const tenantId = 'a1111111-1111-4111-8111-111111111114';
const branchOneId = 'b1111111-1111-4111-8111-111111111114';
const branchTwoId = 'b1111111-1111-4111-8111-111111111115';
const unitId = 'c1111111-1111-4111-8111-111111111114';
const productId = 'd1111111-1111-4111-8111-111111111114';
const archivedProductId = 'e1111111-1111-4111-8111-111111111114';
const ownerUid = 'f1111111-1111-4111-8111-111111111114';
const saleOneId = 'a2111111-2111-4111-8111-111111111114';
const saleTwoId = 'b2111111-2111-4111-8111-111111111114';
const returnId = 'c2111111-2111-4111-8111-111111111114';

let pool: Pool;
let server: Server;
let baseUrl: string;
let ownerDbId: number;
let saleItemOneId: string;
let originalFetch: typeof globalThis.fetch;

before(async () => {
  pool = new Pool({ connectionString: databaseUrl, ssl: false });
  originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    if (url.hostname === 'reports-integrity-test.supabase.co' && url.pathname.endsWith('/auth/v1/user')) {
      return new Response(JSON.stringify({
        id: ownerUid,
        email: 'owner@reports-integrity.test',
        user_metadata: { full_name: 'Reports Integrity Test Owner' },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return originalFetch(input, init);
  }) as typeof globalThis.fetch;

  await pool.query(
    "INSERT INTO tenants (id, name, slug, allow_negative_stock, tax_rate, enable_shifts) VALUES ($1, 'Reports Integrity Test', 'reports-integrity-test', false, '0.00', false)",
    [tenantId],
  );
  await pool.query(
    "INSERT INTO branches (id, tenant_id, name, code) VALUES ($1, $2, 'Report Branch One', 'RP1'), ($3, $2, 'Report Branch Two', 'RP2')",
    [branchOneId, tenantId, branchTwoId],
  );
  const owner = await pool.query(
    "INSERT INTO users (uid, email, full_name) VALUES ($1, 'owner@reports-integrity.test', 'Reports Integrity Test Owner') RETURNING id",
    [ownerUid],
  );
  ownerDbId = owner.rows[0].id;
  await pool.query(
    "INSERT INTO tenant_users (tenant_id, user_id, email, display_name, role, permissions, status) VALUES ($1, $2, 'owner@reports-integrity.test', 'Reports Integrity Test Owner', 'owner', '[]'::jsonb, 'active')",
    [tenantId, ownerDbId],
  );
  await pool.query(
    "INSERT INTO units_of_measure (id, tenant_id, code, name, precision) VALUES ($1, $2, 'EA', 'Each', 0)",
    [unitId, tenantId],
  );
  await pool.query(
    `INSERT INTO products
      (id, tenant_id, sku, name, base_unit_id, purchase_cost, selling_price, taxable, allow_decimal_quantity, reorder_threshold, is_archived)
     VALUES
      ($1, $2, 'REPORT-001', 'Report Product', $3, '60.00', '100.00', false, false, '3.000', false),
      ($4, $2, 'REPORT-ARCHIVED', 'Archived Report Product', $3, '10.00', '20.00', false, false, '5.000', true)`,
    [productId, tenantId, unitId, archivedProductId],
  );
  await pool.query(
    "INSERT INTO inventory_balances (tenant_id, branch_id, product_id, quantity, damaged_quantity, in_transit_quantity) VALUES ($1, $2, $3, '5.000', '1.000', '2.000'), ($1, $4, $3, '2.000', '0.000', '0.000'), ($1, $2, $5, '99.000', '0.000', '0.000')",
    [tenantId, branchOneId, productId, branchTwoId, archivedProductId],
  );
  await pool.query(
    `INSERT INTO sales
      (id, tenant_id, branch_id, receipt_number, status, subtotal, discount_total, tax_total, grand_total, paid_total, balance_due)
     VALUES
      ($1, $2, $3, 'REPORT-RCPT-001', 'completed', '200.00', '0.00', '0.00', '200.00', '200.00', '0.00'),
      ($4, $2, $5, 'REPORT-RCPT-002', 'completed', '100.00', '0.00', '0.00', '100.00', '100.00', '0.00')`,
    [saleOneId, tenantId, branchOneId, saleTwoId, branchTwoId],
  );
  const itemOne = await pool.query(
    `INSERT INTO sale_items
      (tenant_id, sale_id, product_id, unit_id, product_name, unit_name, quantity, base_quantity, unit_price, cost_snapshot, discount, tax_amount, line_total)
     VALUES ($1, $2, $3, $4, 'Report Product', 'Each', '2.000', '2.000', '100.00', '60.00', '0.00', '0.00', '200.00')
     RETURNING id`,
    [tenantId, saleOneId, productId, unitId],
  );
  saleItemOneId = itemOne.rows[0].id;
  await pool.query(
    `INSERT INTO sale_items
      (tenant_id, sale_id, product_id, unit_id, product_name, unit_name, quantity, base_quantity, unit_price, cost_snapshot, discount, tax_amount, line_total)
     VALUES ($1, $2, $3, $4, 'Report Product', 'Each', '1.000', '1.000', '100.00', '50.00', '0.00', '0.00', '100.00')`,
    [tenantId, saleTwoId, productId, unitId],
  );
  await pool.query(
    `INSERT INTO returns
      (id, tenant_id, branch_id, original_sale_id, return_number, reason, refund_method, refund_amount, processed_by)
     VALUES ($1, $2, $3, $4, 'REPORT-RET-001', 'Customer return', 'cash', '100.00', $5)`,
    [returnId, tenantId, branchOneId, saleOneId, ownerDbId],
  );
  await pool.query(
    `INSERT INTO return_items
      (tenant_id, return_id, sale_item_id, product_id, quantity, base_quantity, condition, disposition, refund_line_amount)
     VALUES ($1, $2, $3, $4, '1.000', '1.000', 'sellable', 'restocked', '100.00')`,
    [tenantId, returnId, saleItemOneId, productId],
  );
  await pool.query(
    `INSERT INTO expenses (tenant_id, branch_id, category, payee, amount, payment_method, expense_date, description, recorded_by)
     VALUES ($1, $2, 'Transport', 'Report Payee', '20.00', 'cash', CURRENT_DATE::text, 'Branch one expense', $3),
            ($1, $4, 'Utilities', 'Report Payee', '99.00', 'mpesa', CURRENT_DATE::text, 'Branch two expense', $3)`,
    [tenantId, branchOneId, ownerDbId, branchTwoId],
  );

  const { reportsAndAuditRouter } = await import('../routes/reportsAndAudit.ts');
  const app = express();
  app.use(express.json());
  app.use(reportsAndAuditRouter);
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
    await pool.query('DELETE FROM return_items WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM returns WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM sale_items WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM sales WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM inventory_balances WHERE tenant_id = $1', [tenantId]);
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
  authorization: 'Bearer reports-integrity-owner-token',
  'content-type': 'application/json',
  'x-tenant-id': tenantId,
};

test('inventory report calculates cost and retail valuation, stock status and excludes archived products', async () => {
  const response = await fetch(`${baseUrl}/reports/inventory`, { headers: authHeaders });
  assert.equal(response.status, 200);
  const body = await response.json() as { data: Array<{ branchCode: string; sku: string; quantity: string; damagedQuantity: string; inTransitQuantity: string; costValuation: string; retailValuation: string; status: string }> };
  assert.equal(body.data.length, 2);
  const branchOne = body.data.find((row) => row.branchCode === 'RP1');
  const branchTwo = body.data.find((row) => row.branchCode === 'RP2');
  assert.ok(branchOne);
  assert.ok(branchTwo);
  assert.equal(branchOne.sku, 'REPORT-001');
  assert.equal(Number(branchOne.quantity), 5);
  assert.equal(Number(branchOne.damagedQuantity), 1);
  assert.equal(Number(branchOne.inTransitQuantity), 2);
  assert.equal(Number(branchOne.costValuation), 300);
  assert.equal(Number(branchOne.retailValuation), 500);
  assert.equal(branchOne.status, 'Nominal');
  assert.equal(Number(branchTwo.costValuation), 120);
  assert.equal(branchTwo.status, 'Low Stock');
  assert.equal(body.data.some((row) => row.sku === 'REPORT-ARCHIVED'), false);
});

test('gross-profit report uses sale-time cost, offsets returns and keeps expenses separate by branch', async () => {
  const response = await fetch(`${baseUrl}/reports/gross-profit?branchId=${branchOneId}`, { headers: authHeaders });
  assert.equal(response.status, 200);
  const body = await response.json() as {
    data: {
      summary: { netSalesRevenue: string; costOfGoodsSold: string; grossProfit: string; grossMarginPercent: string; operatingExpensesSeparate: string };
      rows: Array<{ sku: string; netBaseQtySold: string; grossRevenue: string; returnsAmount: string; netRevenue: string; cogs: string; grossProfit: string; marginPercent: string }>;
    };
  };
  assert.equal(body.data.rows.length, 1);
  const row = body.data.rows[0];
  assert.equal(row.sku, 'REPORT-001');
  assert.equal(Number(row.netBaseQtySold), 1);
  assert.equal(Number(row.grossRevenue), 200);
  assert.equal(Number(row.returnsAmount), 100);
  assert.equal(Number(row.netRevenue), 100);
  assert.equal(Number(row.cogs), 60);
  assert.equal(Number(row.grossProfit), 40);
  assert.equal(Number(row.marginPercent), 40);
  assert.equal(Number(body.data.summary.netSalesRevenue), 100);
  assert.equal(Number(body.data.summary.costOfGoodsSold), 60);
  assert.equal(Number(body.data.summary.grossProfit), 40);
  assert.equal(Number(body.data.summary.grossMarginPercent), 40);
  assert.equal(Number(body.data.summary.operatingExpensesSeparate), 20);
});

test('gross-profit report rejects invalid date ranges', async () => {
  const invalid = await fetch(`${baseUrl}/reports/gross-profit?startDate=2026-13-40&endDate=2026-12-14`, { headers: authHeaders });
  assert.equal(invalid.status, 400);
  const reversed = await fetch(`${baseUrl}/reports/gross-profit?startDate=2026-12-15&endDate=2026-12-14`, { headers: authHeaders });
  assert.equal(reversed.status, 400);
});
