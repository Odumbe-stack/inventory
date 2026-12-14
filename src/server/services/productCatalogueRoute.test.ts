import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createServer, type Server } from 'node:http';
import { Pool } from 'pg';

const databaseUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
if (!databaseUrl) throw new Error('TEST_DATABASE_URL must point to an isolated PostgreSQL test database.');

process.env.DATABASE_URL = databaseUrl;
process.env.DATABASE_SSL = 'false';
process.env.SUPABASE_URL = 'https://product-catalogue-test.supabase.co';
process.env.SUPABASE_ANON_KEY = 'product-catalogue-test-anon-key';

const tenantId = 'a3111111-3111-4111-8111-111111111111';
const branchOneId = 'b3111111-3111-4111-8111-111111111111';
const branchTwoId = 'b3111111-3111-4111-8111-111111111112';
const unitEachId = 'c3111111-3111-4111-8111-111111111111';
const unitPackId = 'c3111111-3111-4111-8111-111111111112';
const ownerUid = 'd3111111-3111-4111-8111-111111111111';
const foreignTenantId = 'e3111111-3111-4111-8111-111111111111';
const foreignUnitId = 'f3111111-3111-4111-8111-111111111111';
const foreignProductId = 'a4111111-4111-4111-8111-111111111111';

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
    if (url.hostname === 'product-catalogue-test.supabase.co' && url.pathname.endsWith('/auth/v1/user')) {
      return new Response(JSON.stringify({
        id: ownerUid,
        email: 'owner@product-catalogue.test',
        user_metadata: { full_name: 'Product Catalogue Test Owner' },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return originalFetch(input, init);
  }) as typeof globalThis.fetch;

  await pool.query(
    "INSERT INTO tenants (id, name, slug, allow_negative_stock, tax_rate, enable_shifts) VALUES ($1, 'Product Catalogue Test', 'product-catalogue-test', false, '0.00', false), ($2, 'Foreign Catalogue Test', 'foreign-catalogue-test', false, '0.00', false)",
    [tenantId, foreignTenantId],
  );
  await pool.query(
    "INSERT INTO branches (id, tenant_id, name, code) VALUES ($1, $2, 'Catalogue Branch One', 'PCT1'), ($3, $2, 'Catalogue Branch Two', 'PCT2')",
    [branchOneId, tenantId, branchTwoId],
  );
  const owner = await pool.query(
    "INSERT INTO users (uid, email, full_name) VALUES ($1, 'owner@product-catalogue.test', 'Product Catalogue Test Owner') RETURNING id",
    [ownerUid],
  );
  ownerDbId = owner.rows[0].id;
  await pool.query(
    "INSERT INTO tenant_users (tenant_id, user_id, email, display_name, role, permissions, status) VALUES ($1, $2, 'owner@product-catalogue.test', 'Product Catalogue Test Owner', 'owner', '[]'::jsonb, 'active')",
    [tenantId, ownerDbId],
  );
  await pool.query(
    "INSERT INTO units_of_measure (id, tenant_id, code, name, precision) VALUES ($1, $2, 'EA', 'Each', 0), ($3, $2, 'PK', 'Pack', 0), ($4, $5, 'F-EA', 'Foreign Each', 0)",
    [unitEachId, tenantId, unitPackId, foreignUnitId, foreignTenantId],
  );
  await pool.query(
    "INSERT INTO products (id, tenant_id, sku, name, base_unit_id, purchase_cost, selling_price) VALUES ($1, $2, 'FOREIGN-001', 'Foreign Product', $3, '10.00', '15.00')",
    [foreignProductId, foreignTenantId, foreignUnitId],
  );

  const { catalogueAndInventoryRouter } = await import('../routes/catalogueAndInventory.ts');
  const app = express();
  app.use(express.json());
  app.use(catalogueAndInventoryRouter);
  server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  baseUrl = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  if (server) await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  if (pool) {
    await pool.query('DELETE FROM audit_logs WHERE tenant_id = ANY($1::uuid[])', [[tenantId, foreignTenantId]]);
    await pool.query('DELETE FROM stock_movements WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM inventory_balances WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM product_units WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM products WHERE tenant_id = ANY($1::uuid[])', [[tenantId, foreignTenantId]]);
    await pool.query('DELETE FROM units_of_measure WHERE tenant_id = ANY($1::uuid[])', [[tenantId, foreignTenantId]]);
    await pool.query('DELETE FROM tenant_users WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM branches WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM tenants WHERE id = ANY($1::uuid[])', [[tenantId, foreignTenantId]]);
    await pool.query('DELETE FROM users WHERE uid = $1', [ownerUid]);
    await pool.end();
  }
  if (originalFetch) globalThis.fetch = originalFetch;
});

const authHeaders = {
  authorization: 'Bearer product-catalogue-owner-token',
  'content-type': 'application/json',
  'x-tenant-id': tenantId,
};

function productPayload(sku: string, overrides: Record<string, unknown> = {}) {
  return {
    sku,
    name: 'PVC Pipe 20mm',
    baseUnitId: unitEachId,
    purchaseCost: '100.00',
    sellingPrice: '150.00',
    taxable: false,
    allowDecimalQuantity: false,
    reorderThreshold: '5',
    altUnits: [{ unitId: unitPackId, baseFactor: '10', sellingPrice: '1400.00', isDefaultPurchaseUnit: true }],
    defaultSaleUnitId: unitPackId,
    openingStock: [
      { branchId: branchOneId, quantity: '20' },
      { branchId: branchTwoId, quantity: '5' },
    ],
    ...overrides,
  };
}

async function createProduct(sku: string, overrides: Record<string, unknown> = {}) {
  return fetch(`${baseUrl}/products`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify(productPayload(sku, overrides)),
  });
}

test('product creation saves unit conversions, default selling unit and opening stock for each branch', async () => {
  const response = await createProduct('CATALOGUE-001');
  assert.equal(response.status, 201);
  const body = await response.json() as { data: { id: string; sku: string; sellingPrice: string } };
  assert.equal(body.data.sku, 'CATALOGUE-001');
  assert.equal(Number(body.data.sellingPrice), 150);

  const units = await pool.query(
    'SELECT unit_id, base_factor, selling_price, is_default_sale_unit, is_default_purchase_unit FROM product_units WHERE tenant_id = $1 AND product_id = $2 ORDER BY unit_id',
    [tenantId, body.data.id],
  );
  assert.equal(units.rows.length, 2);
  const pack = units.rows.find((row) => row.unit_id === unitPackId);
  assert.equal(Number(pack.base_factor), 10);
  assert.equal(Number(pack.selling_price), 1400);
  assert.equal(pack.is_default_sale_unit, true);
  assert.equal(pack.is_default_purchase_unit, true);

  const balances = await pool.query(
    'SELECT branch_id, quantity FROM inventory_balances WHERE tenant_id = $1 AND product_id = $2 ORDER BY branch_id',
    [tenantId, body.data.id],
  );
  assert.deepEqual(balances.rows.map((row) => [row.branch_id, Number(row.quantity)]), [
    [branchOneId, 20],
    [branchTwoId, 5],
  ]);
  const movements = await pool.query(
    "SELECT COUNT(*)::int AS count FROM stock_movements WHERE tenant_id = $1 AND product_id = $2 AND source_type = 'product_creation'",
    [tenantId, body.data.id],
  );
  assert.equal(movements.rows[0].count, 2);

  const duplicate = await createProduct('CATALOGUE-001');
  assert.equal(duplicate.status, 409);
});

test('product creation rejects negative costs and fractional thresholds for whole-unit products', async () => {
  const negative = await createProduct('CATALOGUE-NEGATIVE', { purchaseCost: '-1.00' });
  assert.equal(negative.status, 422);

  const fractional = await createProduct('CATALOGUE-FRACTIONAL', { reorderThreshold: '1.5' });
  assert.equal(fractional.status, 422);

  const rows = await pool.query(
    "SELECT COUNT(*)::int AS count FROM products WHERE tenant_id = $1 AND sku IN ('CATALOGUE-NEGATIVE','CATALOGUE-FRACTIONAL')",
    [tenantId],
  );
  assert.equal(rows.rows[0].count, 0);
});

test('product update cannot access a product belonging to another tenant', async () => {
  const response = await fetch(`${baseUrl}/products/${foreignProductId}`, {
    method: 'PATCH',
    headers: authHeaders,
    body: JSON.stringify({ name: 'Cross-tenant overwrite' }),
  });
  assert.equal(response.status, 404);
  const foreign = await pool.query('SELECT name FROM products WHERE id = $1 AND tenant_id = $2', [foreignProductId, foreignTenantId]);
  assert.equal(foreign.rows[0].name, 'Foreign Product');
});

test('product creation audit failure rolls back product, units, stock balances and movements', async () => {
  await pool.query("CREATE OR REPLACE FUNCTION reject_product_create_audit() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN IF NEW.action = ''PRODUCT_CREATED'' THEN RAISE EXCEPTION ''intentional product audit failure''; END IF; RETURN NEW; END;'");
  await pool.query('CREATE TRIGGER reject_product_create_audit_trigger BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION reject_product_create_audit()');
  try {
    const response = await createProduct('CATALOGUE-ROLLBACK');
    assert.equal(response.status, 500);

    const product = await pool.query('SELECT COUNT(*)::int AS count FROM products WHERE tenant_id = $1 AND sku = $2', [tenantId, 'CATALOGUE-ROLLBACK']);
    assert.equal(product.rows[0].count, 0);
    const units = await pool.query("SELECT COUNT(*)::int AS count FROM product_units pu JOIN products p ON p.id = pu.product_id WHERE p.tenant_id = $1 AND p.sku = $2", [tenantId, 'CATALOGUE-ROLLBACK']);
    assert.equal(units.rows[0].count, 0);
    const balances = await pool.query("SELECT COUNT(*)::int AS count FROM inventory_balances ib JOIN products p ON p.id = ib.product_id WHERE p.tenant_id = $1 AND p.sku = $2", [tenantId, 'CATALOGUE-ROLLBACK']);
    assert.equal(balances.rows[0].count, 0);
    const movements = await pool.query("SELECT COUNT(*)::int AS count FROM stock_movements sm JOIN products p ON p.id = sm.product_id WHERE p.tenant_id = $1 AND p.sku = $2", [tenantId, 'CATALOGUE-ROLLBACK']);
    assert.equal(movements.rows[0].count, 0);
  } finally {
    await pool.query('DROP TRIGGER IF EXISTS reject_product_create_audit_trigger ON audit_logs');
    await pool.query('DROP FUNCTION IF EXISTS reject_product_create_audit()');
  }
});
