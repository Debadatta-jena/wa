// PostgreSQL connection for the scale phase (see PLAN.md / ADR 0001's trigger).
//
// The running API still uses SQLite (src/db.js) until the asynchronous data
// layer port lands; this module is used by the migration tooling and will be
// the single connection point for the ported repositories.
import pg from 'pg';

// int8 comes back as a string by default. Every bigint here is an id, epoch
// milliseconds or micros - all far below 2^53 - so returning a Number keeps
// the existing SQLite-shaped code working without precision loss.
pg.types.setTypeParser(20, (value) => Number(value));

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
