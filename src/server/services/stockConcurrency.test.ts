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
