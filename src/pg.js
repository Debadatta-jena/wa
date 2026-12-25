// PostgreSQL connection used whenever DATABASE_URL is set (production, and the
// PostgreSQL test run via TEST_DATABASE_URL -> tests/test-setup.js). Without
// DATABASE_URL the app runs on SQLite (src/db.js) for local dev and tests.
import pg from 'pg';

// int8 comes back as a string by default. Every bigint here is an id, epoch
// milliseconds or micros - all far below 2^53 - so returning a Number keeps
// the existing SQLite-shaped code working without precision loss.
pg.types.setTypeParser(20, (value) => Number(value));
// SUM()/AVG() over bigint columns come back as numeric. Like int8 above, every
// numeric in this schema is a count, cent or micro amount far below 2^53, so
// returning a Number keeps SQLite's result types (and API payloads) identical.
pg.types.setTypeParser(1700, (value) => (value === null ? null : Number(value)));

export const DATABASE_URL =
  process.env.DATABASE_URL || 'postgres://wa_bot:0000@127.0.0.1:5432/wa_bot';

export const pool = new pg.Pool({
  connectionString: DATABASE_URL,
  max: Number(process.env.PG_POOL_MAX) || 10,
});

export function query(text, params) {
  return pool.query(text, params);
}

/** Run `fn(client)` inside a transaction, rolling back on any error. */
export async function withTransaction(fn) {
  const client = await pool.connect();
  try {
    await client.query('begin');
    const result = await fn(client);
    await client.query('commit');
    return result;
  } catch (error) {
    await client.query('rollback').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}
