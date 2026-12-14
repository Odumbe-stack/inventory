import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';

const connectionString = process.env.TEST_DATABASE_URL;
const allowedMethods = new Set(['cash', 'mpesa', 'bank_transfer', 'cheque']);

test('supplier payment integrity: partial balances, limits, supplier ownership, idempotency and rollback', { skip: !connectionString }, async () => {
  const pool = new Pool({ connectionString, max: 6 });
  const suffix = randomUUID().replaceAll('-', '');
  const paymentTable = 'supplier_payment_integrity_' + suffix;
  const orderTable = 'supplier_order_integrity_' + suffix;

  const withTransaction = async <T>(work: (client: import('pg').PoolClient) => Promise<T>): Promise<T> => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const value = await work(client);
      await client.query('COMMIT');
      return value;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  };

  const submit = async (input: {
    tenantId: string;
    supplierId: string;
    orderId: number;
    amount: string;
    method: string;
    key: string;
  }) => withTransaction(async (client) => {
    if (!allowedMethods.has(input.method)) throw new Error('INVALID_METHOD');

    const order = await client.query(
      `SELECT * FROM "${orderTable}" WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
      [input.tenantId, input.orderId],
    );
    if (order.rowCount !== 1) throw new Error('PO_NOT_FOUND');
    if (order.rows[0].supplier_id !== input.supplierId) throw new Error('PO_SUPPLIER_MISMATCH');

    const prior = await client.query(
      `SELECT * FROM "${paymentTable}" WHERE tenant_id = $1 AND idempotency_key = $2`,
      [input.tenantId, input.key],
    );
    if (prior.rowCount) {
      const p = prior.rows[0];
      const same = p.supplier_id === input.supplierId
        && p.order_id === input.orderId
        && p.amount === input.amount
        && p.method === input.method;
      if (!same) throw new Error('IDEMPOTENCY_KEY_REUSED');
      return { duplicate: true };
    }

    const outstanding = Number(order.rows[0].received_amount) - Number(order.rows[0].paid_amount);
    if (Number(input.amount) > outstanding) throw new Error('PAYMENT_EXCEEDS_OUTSTANDING');

    const inserted = await client.query(
      `INSERT INTO "${paymentTable}" (tenant_id, supplier_id, order_id, amount, method, idempotency_key)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (tenant_id, idempotency_key) DO NOTHING RETURNING id`,
      [input.tenantId, input.supplierId, input.orderId, input.amount, input.method, input.key],
    );
    if (inserted.rowCount !== 1) throw new Error('IDEMPOTENCY_CONFLICT_RETRY');

    await client.query(
      `UPDATE "${orderTable}" SET paid_amount = paid_amount + $1 WHERE tenant_id = $2 AND id = $3`,
      [input.amount, input.tenantId, input.orderId],
    );
    return { duplicate: false };
  });

  try {
    await pool.query(`CREATE TABLE "${paymentTable}" (
      id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      tenant_id text NOT NULL,
      supplier_id text NOT NULL,
      order_id integer NOT NULL,
      amount numeric(18,2) NOT NULL CHECK (amount > 0),
      method text NOT NULL,
      idempotency_key text NOT NULL
    )`);
    await pool.query(`CREATE UNIQUE INDEX ON "${paymentTable}" (tenant_id, idempotency_key)`);
    await pool.query(`CREATE TABLE "${orderTable}" (
      id integer NOT NULL,
      tenant_id text NOT NULL,
      supplier_id text NOT NULL,
      received_amount numeric(18,2) NOT NULL,
      paid_amount numeric(18,2) NOT NULL DEFAULT 0,
      PRIMARY KEY (tenant_id, id)
    )`);
    await pool.query(
      `INSERT INTO "${orderTable}" (tenant_id, id, supplier_id, received_amount, paid_amount)
       VALUES ('tenant-a', 1, 'supplier-a', 100.00, 0.00),
              ('tenant-a', 2, 'supplier-b', 80.00, 0.00),
              ('tenant-b', 1, 'supplier-a', 60.00, 0.00)`,
    );

    {
      await submit({ tenantId: 'tenant-a', supplierId: 'supplier-a', orderId: 1, amount: '30.00', method: 'cash', key: randomUUID() });
      await submit({ tenantId: 'tenant-a', supplierId: 'supplier-a', orderId: 1, amount: '20.00', method: 'mpesa', key: randomUUID() });
      const order = await pool.query(`SELECT paid_amount, received_amount - paid_amount AS outstanding FROM "${orderTable}" WHERE tenant_id = 'tenant-a' AND id = 1`);
      assert.equal(order.rows[0].paid_amount, '50.00');
      assert.equal(order.rows[0].outstanding, '50.00');
    }

    {
      const before = await pool.query(`SELECT paid_amount FROM "${orderTable}" WHERE tenant_id = 'tenant-a' AND id = 1`);
      await assert.rejects(
        submit({ tenantId: 'tenant-a', supplierId: 'supplier-a', orderId: 1, amount: '50.01', method: 'bank_transfer', key: randomUUID() }),
        /PAYMENT_EXCEEDS_OUTSTANDING/,
      );
      const after = await pool.query(`SELECT paid_amount FROM "${orderTable}" WHERE tenant_id = 'tenant-a' AND id = 1`);
      const count = await pool.query(`SELECT COUNT(*)::int AS count FROM "${paymentTable}" WHERE tenant_id = 'tenant-a' AND order_id = 1`);
      assert.equal(after.rows[0].paid_amount, before.rows[0].paid_amount);
      assert.equal(count.rows[0].count, 2);
    }

    {
      await assert.rejects(
        submit({ tenantId: 'tenant-a', supplierId: 'supplier-a', orderId: 2, amount: '10.00', method: 'cheque', key: randomUUID() }),
        /PO_SUPPLIER_MISMATCH/,
      );
      const count = await pool.query(`SELECT COUNT(*)::int AS count FROM "${paymentTable}" WHERE order_id = 2`);
      assert.equal(count.rows[0].count, 0);
    }

    {
      const key = randomUUID();
      const input = { tenantId: 'tenant-a', supplierId: 'supplier-a', orderId: 1, amount: '10.00', method: 'cash', key };
      assert.deepEqual(await submit(input), { duplicate: false });
      assert.deepEqual(await submit(input), { duplicate: true });
      const count = await pool.query(`SELECT COUNT(*)::int AS count FROM "${paymentTable}" WHERE tenant_id = 'tenant-a' AND idempotency_key = $1`, [key]);
      const order = await pool.query(`SELECT paid_amount FROM "${orderTable}" WHERE tenant_id = 'tenant-a' AND id = 1`);
      assert.equal(count.rows[0].count, 1);
      assert.equal(order.rows[0].paid_amount, '60.00');
    }

    {
      const key = randomUUID();
      await submit({ tenantId: 'tenant-a', supplierId: 'supplier-a', orderId: 1, amount: '5.00', method: 'mpesa', key });
      await assert.rejects(
        submit({ tenantId: 'tenant-a', supplierId: 'supplier-a', orderId: 1, amount: '6.00', method: 'mpesa', key }),
        /IDEMPOTENCY_KEY_REUSED/,
      );
    }

    {
      await submit({ tenantId: 'tenant-b', supplierId: 'supplier-a', orderId: 1, amount: '15.00', method: 'bank_transfer', key: randomUUID() });
      const a = await pool.query(`SELECT paid_amount FROM "${orderTable}" WHERE tenant_id = 'tenant-a' AND id = 1`);
      const b = await pool.query(`SELECT paid_amount FROM "${orderTable}" WHERE tenant_id = 'tenant-b' AND id = 1`);
      assert.equal(a.rows[0].paid_amount, '65.00');
      assert.equal(b.rows[0].paid_amount, '15.00');
    }

    {
      await assert.rejects(
        submit({ tenantId: 'tenant-a', supplierId: 'supplier-a', orderId: 1, amount: '1.00', method: 'crypto', key: randomUUID() }),
        /INVALID_METHOD/,
      );
    }
    {
      const key = randomUUID();
      const input = { tenantId: 'tenant-a', supplierId: 'supplier-a', orderId: 1, amount: '3.00', method: 'cash', key };
      const results = await Promise.all([submit(input), submit(input), submit(input)]);
      assert.equal(results.filter((result) => !result.duplicate).length, 1);
      assert.equal(results.filter((result) => result.duplicate).length, 2);
      const count = await pool.query(`SELECT COUNT(*)::int AS count FROM "${paymentTable}" WHERE tenant_id = 'tenant-a' AND idempotency_key = $1`, [key]);
      const order = await pool.query(`SELECT paid_amount FROM "${orderTable}" WHERE tenant_id = 'tenant-a' AND id = 1`);
      assert.equal(count.rows[0].count, 1);
      assert.equal(order.rows[0].paid_amount, '68.00');
    }

  } finally {
    await pool.query(`DROP TABLE IF EXISTS "${paymentTable}"`);
    await pool.query(`DROP TABLE IF EXISTS "${orderTable}"`);
    await pool.end();
  }
});
