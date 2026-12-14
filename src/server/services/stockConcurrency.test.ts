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
