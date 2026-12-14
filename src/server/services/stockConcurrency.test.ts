import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';

const connectionString = process.env.TEST_DATABASE_URL;

test('concurrent stock deductions cannot oversell a balance', { skip: !connectionString }, async () => {
  const pool = new Pool({ connectionString, max: 4 });
  const table = `stock_race_test_${randomUUID().replaceAll('-', '')}`;

  try {
    await pool.query(`CREATE TABLE "${table}" (id integer PRIMARY KEY, quantity numeric(18,3) NOT NULL)`);
    await pool.query(`INSERT INTO "${table}" (id, quantity) VALUES (1, 10.000)`);

    const deduct = async () => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await client.query(
          `UPDATE "${table}"
             SET quantity = quantity - $1
           WHERE id = $2 AND quantity >= $1
           RETURNING quantity`,
          ['7.000', 1],
        );
        await client.query('COMMIT');
        return result.rowCount === 1 ? result.rows[0].quantity : null;
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    };

    const outcomes = await Promise.all([deduct(), deduct()]);
    assert.equal(outcomes.filter((value) => value !== null).length, 1);
    assert.equal(outcomes.filter((value) => value === null).length, 1);

    const balance = await pool.query(`SELECT quantity FROM "${table}" WHERE id = 1`);
    assert.equal(balance.rows[0].quantity, '3.000');
  } finally {
    await pool.query(`DROP TABLE IF EXISTS "${table}"`);
    await pool.end();
  }
});


test('concurrent stock receipts preserve every increment', { skip: !connectionString }, async () => {
  const pool = new Pool({ connectionString, max: 4 });
  const table = `stock_increment_test_${randomUUID().replaceAll('-', '')}`;

  try {
    await pool.query(`CREATE TABLE "${table}" (id integer PRIMARY KEY, quantity numeric(18,3) NOT NULL)`);
    await pool.query(`INSERT INTO "${table}" (id, quantity) VALUES (1, 0.000)`);

    const receive = async () => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await client.query(
          `UPDATE "${table}"
             SET quantity = quantity + $1
           WHERE id = $2
           RETURNING quantity`,
          ['2.500', 1],
        );
        await client.query('COMMIT');
        return result.rows[0].quantity;
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    };

    await Promise.all([receive(), receive(), receive(), receive()]);
    const balance = await pool.query(`SELECT quantity FROM "${table}" WHERE id = 1`);
    assert.equal(balance.rows[0].quantity, '10.000');
  } finally {
    await pool.query(`DROP TABLE IF EXISTS "${table}"`);
    await pool.end();
  }
});


test('concurrent shift opening permits only one open shift per branch lock key', { skip: !connectionString }, async () => {
  const pool = new Pool({ connectionString, max: 4 });
  const table = `shift_open_race_${randomUUID().replaceAll('-', '')}`;
  const lockKey = `cashier-shift:test-tenant:test-branch:${randomUUID()}`;

  try {
    await pool.query(`CREATE TABLE "${table}" (id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY, status text NOT NULL)`);

    const openShift = async () => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [lockKey]);
        const existing = await client.query(`SELECT id FROM "${table}" WHERE status = 'open' LIMIT 1`);
        if (existing.rowCount) {
          await client.query('COMMIT');
          return false;
        }
        await client.query(`INSERT INTO "${table}" (status) VALUES ('open')`);
        await client.query('COMMIT');
        return true;
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    };

    const outcomes = await Promise.all([openShift(), openShift()]);
    assert.equal(outcomes.filter(Boolean).length, 1);
    const active = await pool.query(`SELECT COUNT(*)::int AS count FROM "${table}" WHERE status = 'open'`);
    assert.equal(active.rows[0].count, 1);
  } finally {
    await pool.query(`DROP TABLE IF EXISTS "${table}"`);
    await pool.end();
  }
});

test('concurrent drawer paid-outs cannot spend the same cash twice', { skip: !connectionString }, async () => {
  const pool = new Pool({ connectionString, max: 4 });
  const table = `shift_paidout_race_${randomUUID().replaceAll('-', '')}`;

  try {
    await pool.query(`CREATE TABLE "${table}" (
      id integer PRIMARY KEY,
      opening_float numeric(18,2) NOT NULL,
      cash_sales_total numeric(18,2) NOT NULL,
      cash_refunds_total numeric(18,2) NOT NULL,
      paid_outs_total numeric(18,2) NOT NULL
    )`);
    await pool.query(`INSERT INTO "${table}" VALUES (1, 100.00, 0.00, 0.00, 0.00)`);

    const payOut = async () => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const current = await client.query(`SELECT * FROM "${table}" WHERE id = 1 FOR UPDATE`);
        const row = current.rows[0];
        const available = Number(row.opening_float) + Number(row.cash_sales_total) -
          Number(row.cash_refunds_total) - Number(row.paid_outs_total);
        if (available < 70) {
          await client.query('ROLLBACK');
          return false;
        }
        await client.query(`UPDATE "${table}" SET paid_outs_total = paid_outs_total + 70 WHERE id = 1`);
        await client.query('COMMIT');
        return true;
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    };

    const outcomes = await Promise.all([payOut(), payOut()]);
    assert.equal(outcomes.filter(Boolean).length, 1);
    const balance = await pool.query(`SELECT paid_outs_total FROM "${table}" WHERE id = 1`);
    assert.equal(balance.rows[0].paid_outs_total, '70.00');
  } finally {
    await pool.query(`DROP TABLE IF EXISTS "${table}"`);
    await pool.end();
  }
});


test('a Safaricom receipt can only be credited once per tenant', { skip: !connectionString }, async () => {
  const pool = new Pool({ connectionString, max: 4 });
  const table = `mpesa_receipt_unique_${randomUUID().replaceAll('-', '')}`;

  try {
    await pool.query(`CREATE TABLE "${table}" (
      id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      tenant_id text NOT NULL,
      method text NOT NULL,
      provider_reference text
    )`);
    await pool.query(`CREATE UNIQUE INDEX ON "${table}" (tenant_id, provider_reference)
      WHERE method = 'mpesa' AND provider_reference IS NOT NULL`);

    const recordReceipt = async (tenantId: string) => {
      try {
        await pool.query(
          `INSERT INTO "${table}" (tenant_id, method, provider_reference)
           VALUES ($1, 'mpesa', 'QAB123RECEIPT')`,
          [tenantId],
        );
        return true;
      } catch (error) {
        if ((error as { code?: string }).code === '23505') return false;
        throw error;
      }
    };

    const outcomes = await Promise.all([recordReceipt('tenant-a'), recordReceipt('tenant-a')]);
    assert.equal(outcomes.filter(Boolean).length, 1);
    assert.equal(await recordReceipt('tenant-b'), true);
    const count = await pool.query(`SELECT COUNT(*)::int AS count FROM "${table}"`);
    assert.equal(count.rows[0].count, 2);
  } finally {
    await pool.query(`DROP TABLE IF EXISTS "${table}"`);
    await pool.end();
  }
});

test('an STK query failure cannot overwrite a successful callback result', { skip: !connectionString }, async () => {
  const pool = new Pool({ connectionString, max: 2 });
  const table = `mpesa_callback_state_${randomUUID().replaceAll('-', '')}`;

  try {
    await pool.query(`CREATE TABLE "${table}" (
      id integer PRIMARY KEY,
      status text NOT NULL,
      result_code integer,
      callback_payload jsonb
    )`);
    await pool.query(`INSERT INTO "${table}" VALUES (1, 'callback_received', 0, '{"Body":{"stkCallback":{"ResultCode":0}}}')`);

    await pool.query(
      `UPDATE "${table}"
       SET result_code = CASE WHEN status = 'callback_received' THEN result_code ELSE $1 END,
           status = CASE
             WHEN status = 'callback_received' AND $1 = 0 THEN 'succeeded'
             WHEN status = 'callback_received' THEN 'callback_received'
             WHEN $1 = 0 THEN 'succeeded'
             ELSE 'failed'
           END
       WHERE id = 1 AND status IN ('pending','callback_received')`,
      [1032],
    );

    const result = await pool.query(`SELECT status, result_code FROM "${table}" WHERE id = 1`);
    assert.equal(result.rows[0].status, 'callback_received');
    assert.equal(result.rows[0].result_code, 0);
  } finally {
    await pool.query(`DROP TABLE IF EXISTS "${table}"`);
    await pool.end();
  }
});


test('the first successful callback is retained when STK Query completed first', { skip: !connectionString }, async () => {
  const pool = new Pool({ connectionString, max: 2 });
  const table = `mpesa_callback_first_write_${randomUUID().replaceAll('-', '')}`;

  try {
    await pool.query(`CREATE TABLE "${table}" (
      id integer PRIMARY KEY,
      status text NOT NULL,
      result_code integer,
      callback_payload jsonb
    )`);
    await pool.query(`INSERT INTO "${table}" VALUES (1, 'succeeded', 0, NULL)`);

    const callback = { Body: { stkCallback: { ResultCode: 0 } } };
    await pool.query(
      `UPDATE "${table}"
       SET result_code = $1,
           callback_payload = $2,
           status = CASE
             WHEN $1 = 0 AND status = 'succeeded' THEN 'succeeded'
             WHEN $1 = 0 THEN 'callback_received'
             ELSE 'failed'
           END
       WHERE id = 1 AND callback_payload IS NULL
         AND status IN ('pending','callback_received','succeeded')`,
      [0, callback],
    );

    const replay = { Body: { stkCallback: { ResultCode: 1032 } } };
    await pool.query(
      `UPDATE "${table}"
       SET result_code = $1, callback_payload = $2,
           status = CASE WHEN $1 = 0 THEN 'callback_received' ELSE 'failed' END
       WHERE id = 1 AND callback_payload IS NULL
         AND status IN ('pending','callback_received','succeeded')`,
      [1032, replay],
    );

    const result = await pool.query(`SELECT status, result_code, callback_payload FROM "${table}" WHERE id = 1`);
    assert.equal(result.rows[0].status, 'succeeded');
    assert.equal(result.rows[0].result_code, 0);
    assert.equal(result.rows[0].callback_payload.Body.stkCallback.ResultCode, 0);
  } finally {
    await pool.query(`DROP TABLE IF EXISTS "${table}"`);
    await pool.end();
  }
});
