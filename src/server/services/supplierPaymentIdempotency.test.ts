import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';

const connectionString = process.env.TEST_DATABASE_URL;

test('supplier payment idempotency prevents duplicate financial increments', { skip: !connectionString }, async () => {
  const pool = new Pool({ connectionString, max: 4 });
  const suffix = randomUUID().replaceAll('-', '');
  const paymentTable = 'supplier_payment_retry_' + suffix;
  const orderTable = 'supplier_order_retry_' + suffix;

  try {
    await pool.query('CREATE TABLE "' + paymentTable + '" (id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY, tenant_id text NOT NULL, idempotency_key text, amount numeric(18,2) NOT NULL)');
    await pool.query('CREATE UNIQUE INDEX ON "' + paymentTable + '" (tenant_id, idempotency_key)');
    await pool.query('CREATE TABLE "' + orderTable + '" (id integer PRIMARY KEY, paid_amount numeric(18,2) NOT NULL)');
    await pool.query('INSERT INTO "' + orderTable + '" VALUES (1, 0.00)');

    const submit = async () => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query('SELECT id FROM "' + orderTable + '" WHERE id = 1 FOR UPDATE');
        const inserted = await client.query(
          'INSERT INTO "' + paymentTable + '" (tenant_id, idempotency_key, amount) VALUES ($1, $2, $3) ON CONFLICT (tenant_id, idempotency_key) DO NOTHING RETURNING id',
          ['tenant-a', 'same-key', '25.00'],
        );
        if (inserted.rowCount === 1) {
          await client.query('UPDATE "' + orderTable + '" SET paid_amount = paid_amount + 25.00 WHERE id = 1');
        }
        await client.query('COMMIT');
        return inserted.rowCount === 1;
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    };

    const results = await Promise.all([submit(), submit(), submit()]);
    assert.equal(results.filter(Boolean).length, 1);
    const payments = await pool.query('SELECT COUNT(*)::int AS count FROM "' + paymentTable + '"');
    const order = await pool.query('SELECT paid_amount FROM "' + orderTable + '" WHERE id = 1');
    assert.equal(payments.rows[0].count, 1);
    assert.equal(order.rows[0].paid_amount, '25.00');
  } finally {
    await pool.query('DROP TABLE IF EXISTS "' + paymentTable + '"');
    await pool.query('DROP TABLE IF EXISTS "' + orderTable + '"');
    await pool.end();
  }
});
