import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createServer, type Server } from 'node:http';
import { Pool } from 'pg';

const databaseUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
if (!databaseUrl) throw new Error('TEST_DATABASE_URL must point to an isolated PostgreSQL test database.');

process.env.DATABASE_URL = databaseUrl;
process.env.DATABASE_SSL = 'false';
process.env.SUPABASE_URL = 'https://inventory-adjustment-test.supabase.co';
process.env.SUPABASE_ANON_KEY = 'inventory-adjustment-test-anon-key';

const tenantId = 'a1111111-1111-4111-8111-111111111111';
const otherTenantId = 'a2222222-2222-4222-8222-222222222222';
const branchId = 'b1111111-1111-4111-8111-111111111111';
const unitId = 'c1111111-1111-4111-8111-111111111111';
const productId = 'd1111111-1111-4111-8111-111111111111';
const otherProductId = 'd2222222-2222-4222-8222-222222222222';
const ownerUid = 'e1111111-1111-4111-8111-111111111111';

let pool: Pool;
let server: Server;
let baseUrl: string;
let originalFetch: typeof globalThis.fetch;

before(async () => {
  pool = new Pool({ connectionString: databaseUrl, ssl: false });

  originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    if (url.hostname === 'inventory-adjustment-test.supabase.co' && url.pathname.endsWith('/auth/v1/user')) {
      const headers = new Headers(input instanceof Request ? input.headers : undefined);
      new Headers(init?.headers).forEach((value, key) => headers.set(key, value));
      const token = (headers.get('authorization') || '').replace(/^Bearer\\s+/i, '');
      if (token === 'inventory-owner-token') {
        return new Response(JSON.stringify({
          id: ownerUid,
          email: 'owner@inventory-adjustment.test',
          user_metadata: { full_name: 'Inventory Adjustment Test Owner' },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify({ message: 'Invalid token' }), {
        status: 401,
        headers: { 'content-type': 'application/json' },
      });
    }
    return originalFetch(input, init);
  }) as typeof globalThis.fetch;

  await pool.query(
    "INSERT INTO tenants (id, name, slug, allow_negative_stock) VALUES ($1, 'Inventory Adjustment Test', 'inventory-adjustment-test', false), ($2, 'Other Inventory Tenant', 'inventory-adjustment-other', false)",
    [tenantId, otherTenantId],
  );
  await pool.query(
    "INSERT INTO branches (id, tenant_id, name, code) VALUES ($1, $2, 'Adjustment Test Branch', 'ADJ1')",
    [branchId, tenantId],
  );
  await pool.query(
    "INSERT INTO tenant_users (tenant_id, email, display_name, role, permissions, status) VALUES ($1, 'owner@inventory-adjustment.test', 'Inventory Adjustment Test Owner', 'owner', '[]'::jsonb, 'active')",
    [tenantId],
  );
  await pool.query(
    "INSERT INTO units_of_measure (id, tenant_id, code, name, precision) VALUES ($1, $2, 'EA', 'Each', 0)",
    [unitId, tenantId],
  );
  await pool.query(
    "INSERT INTO products (id, tenant_id, sku, name, base_unit_id, allow_decimal_quantity) VALUES ($1, $3, 'ADJ-001', 'Adjustment Test Product', $4, false), ($2, $5, 'OTHER-001', 'Other Tenant Product', $4, false)",
    [productId, otherProductId, tenantId, unitId, otherTenantId],
  );
  await pool.query(
    "INSERT INTO inventory_balances (tenant_id, branch_id, product_id, quantity, damaged_quantity) VALUES ($1, $2, $3, '10.000', '0.000')",
    [tenantId, branchId, productId],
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
    await pool.query('DELETE FROM audit_logs WHERE tenant_id = ANY($1::uuid[])', [[tenantId, otherTenantId]]);
    await pool.query('DELETE FROM stock_movements WHERE tenant_id = ANY($1::uuid[])', [[tenantId, otherTenantId]]);
    await pool.query('DELETE FROM inventory_balances WHERE tenant_id = ANY($1::uuid[])', [[tenantId, otherTenantId]]);
    await pool.query('DELETE FROM products WHERE tenant_id = ANY($1::uuid[])', [[tenantId, otherTenantId]]);
    await pool.query('DELETE FROM units_of_measure WHERE id = $1', [unitId]);
    await pool.query('DELETE FROM tenant_users WHERE tenant_id = ANY($1::uuid[])', [[tenantId, otherTenantId]]);
    await pool.query('DELETE FROM branches WHERE tenant_id = ANY($1::uuid[])', [[tenantId, otherTenantId]]);
    await pool.query('DELETE FROM tenants WHERE id = ANY($1::uuid[])', [[tenantId, otherTenantId]]);
    await pool.query('DELETE FROM users WHERE uid = $1', [ownerUid]);
    await pool.end();
  }
  if (originalFetch) globalThis.fetch = originalFetch;
});

async function adjust(body: Record<string, unknown>, requestedTenantId = tenantId) {
  return fetch(`${baseUrl}/inventory/adjustments`, {
    method: 'POST',
    headers: {
      authorization: 'Bearer inventory-owner-token',
      'content-type': 'application/json',
      'x-tenant-id': requestedTenantId,
    },
    body: JSON.stringify(body),
  });
}

const payload = (overrides: Record<string, unknown> = {}) => ({
  branchId,
  productId,
  adjustmentType: 'adjustment',
  quantity: '5',
  reason: 'Phase 4 integration test adjustment',
  ...overrides,
});

test('authenticated inventory adjustments preserve stock, ledger, tenant and audit integrity', async () => {
  const missingReason = await adjust(payload({ reason: '   ' }));
  assert.equal(missingReason.status, 400, 'an adjustment without a meaningful reason must be rejected');

  const foreignProduct = await adjust(payload({ productId: otherProductId }));
  assert.equal(foreignProduct.status, 404, 'a product owned by another tenant must not be adjustable');

  const created = await adjust(payload());
  assert.equal(created.status, 201);
  const createdBody = await created.json() as { data: { balance: { quantity: string }; movement: { movementType: string; quantityDelta: string } } };
  assert.equal(Number(createdBody.data.balance.quantity), 15);
  assert.equal(createdBody.data.movement.movementType, 'adjustment');
  assert.equal(Number(createdBody.data.movement.quantityDelta), 5);

  const negativeStock = await adjust(payload({ quantity: '-20' }));
  assert.equal(negativeStock.status, 409, 'negative stock must be blocked when tenant policy disables it');

  const fractionalWholeUnit = await adjust(payload({ quantity: '1.5' }));
  assert.equal(fractionalWholeUnit.status, 422, 'products configured for whole quantities must reject fractions');

  const damage = await adjust(payload({ adjustmentType: 'damage', quantity: '2', reason: 'Damaged during handling' }));
  assert.equal(damage.status, 201);
  const damageBody = await damage.json() as { data: { balance: { quantity: string; damagedQuantity: string }; movement: { movementType: string; quantityDelta: string } } };
  assert.equal(Number(damageBody.data.balance.quantity), 13);
  assert.equal(Number(damageBody.data.balance.damagedQuantity), 2);
  assert.equal(damageBody.data.movement.movementType, 'damage');
  assert.equal(Number(damageBody.data.movement.quantityDelta), -2);

  const stockCount = await adjust(payload({ adjustmentType: 'stock_count', quantity: '8', reason: 'Physical stock count' }));
  assert.equal(stockCount.status, 201);
  const countBody = await stockCount.json() as { data: { balance: { quantity: string }; movement: { movementType: string; quantityDelta: string } } };
  assert.equal(Number(countBody.data.balance.quantity), 8);
  assert.equal(countBody.data.movement.movementType, 'stock_count');
  assert.equal(Number(countBody.data.movement.quantityDelta), -5);

  const beforeFailure = await pool.query(
    'SELECT quantity, damaged_quantity FROM inventory_balances WHERE tenant_id = $1 AND branch_id = $2 AND product_id = $3',
    [tenantId, branchId, productId],
  );
  const movementCountBefore = await pool.query(
    'SELECT COUNT(*)::int AS count FROM stock_movements WHERE tenant_id = $1 AND product_id = $2',
    [tenantId, productId],
  );

  await pool.query("CREATE OR REPLACE FUNCTION reject_stock_adjustment_audit() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN IF NEW.action = ''STOCK_ADJUSTED'' THEN RAISE EXCEPTION ''intentional integration-test audit failure''; END IF; RETURN NEW; END;'");
  await pool.query('CREATE TRIGGER reject_stock_adjustment_audit_trigger BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION reject_stock_adjustment_audit()');
  try {
    const failedAudit = await adjust(payload({ quantity: '3', reason: 'Must roll back when audit fails' }));
    assert.equal(failedAudit.status, 500);
    const afterFailure = await pool.query(
      'SELECT quantity, damaged_quantity FROM inventory_balances WHERE tenant_id = $1 AND branch_id = $2 AND product_id = $3',
      [tenantId, branchId, productId],
    );
    assert.deepEqual(afterFailure.rows, beforeFailure.rows, 'balance mutation must roll back if audit logging fails');
    const movementCountAfter = await pool.query(
      'SELECT COUNT(*)::int AS count FROM stock_movements WHERE tenant_id = $1 AND product_id = $2',
      [tenantId, productId],
    );
    assert.equal(movementCountAfter.rows[0].count, movementCountBefore.rows[0].count, 'stock ledger insert must roll back with the balance');
  } finally {
    await pool.query('DROP TRIGGER IF EXISTS reject_stock_adjustment_audit_trigger ON audit_logs');
    await pool.query('DROP FUNCTION IF EXISTS reject_stock_adjustment_audit()');
  }

  const audit = await pool.query(
    "SELECT COUNT(*)::int AS count FROM audit_logs WHERE tenant_id = $1 AND action = 'STOCK_ADJUSTED' AND entity_id = $2",
    [tenantId, productId],
  );
  assert.equal(audit.rows[0].count, 3, 'successful adjustment, damage, and stock-count operations each write one audit event');
});
