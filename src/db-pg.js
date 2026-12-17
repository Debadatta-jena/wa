// Async PostgreSQL data layer - the target of the SQLite -> Postgres port.
//
// It deliberately mirrors better-sqlite3's shape so the port is mechanical:
//
//   const row  = await db.prepare('select * from businesses where id=?').get(id);
//   const rows = await db.prepare('select * from messages where business_id=?').all(id);
//   const { changes, lastInsertRowid } =
//     await db.prepare('insert into ... returning id').run(...values);
//   await db.transaction(async () => { ... })(...args);
//
// `?` placeholders are rewritten to $1..$n (string literals and comments are
// skipped), transactions are routed through AsyncLocalStorage so nested calls
// share one connection, and a nested transaction becomes a savepoint.
//
// The running app still imports ./db.js (SQLite) until every module is ported.
import { AsyncLocalStorage } from 'node:async_hooks';

import { pool as defaultPool } from './pg.js';

/** Rewrite `?` to $1..$n, ignoring quoted strings and SQL comments. */
export function toPgPlaceholders(sql) {
  const text = String(sql ?? '');
  let out = '';
  let index = 0;
  let mode = null; // "single", "double", "line", "block"
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    const next = text[i + 1];

    if (mode === 'single') {
      out += char;
      if (char === "'" && next === "'") {
        out += next;
        i += 1;
      } else if (char === "'") mode = null;
      continue;
    }
    if (mode === 'double') {
      out += char;
      if (char === '"') mode = null;
      continue;
    }
    if (mode === 'line') {
      out += char;
      if (char === '\n') mode = null;
      continue;
    }
    if (mode === 'block') {
      out += char;
      if (char === '*' && next === '/') {
        out += next;
        i += 1;
        mode = null;
      }
      continue;
    }

    if (char === "'") mode = 'single';
    else if (char === '"') mode = 'double';
    else if (char === '-' && next === '-') mode = 'line';
    else if (char === '/' && next === '*') mode = 'block';
    else if (char === '?') {
      index += 1;
      out += `$${index}`;
      continue;
    }
    out += char;
  }
  return out;
}

/** Bind the async API to one pool (tests pass an isolated pool). */
export function createDb(pool) {
  if (!pool) throw new Error('createDb needs a pg pool');
  const transactionStore = new AsyncLocalStorage();
  const connection = () => transactionStore.getStore() ?? pool;

  function prepare(sql) {
    const text = toPgPlaceholders(sql);
    return {
      async get(...params) {
        const result = await connection().query(text, params);
        return result.rows[0];
      },
      async all(...params) {
        const result = await connection().query(text, params);
        return result.rows;
      },
      async run(...params) {
        const result = await connection().query(text, params);
        return {
          changes: result.rowCount ?? 0,
          // `insert ... returning id` keeps the SQLite idiom working.
          lastInsertRowid: result.rows?.[0]?.id ?? null,
          rows: result.rows ?? [],
        };
      },
    };
  }

  async function exec(sql) {
    return connection().query(sql);
  }

  /**
   * Returns an async function that runs `fn` in a transaction.
   * Nested calls reuse the outer connection through a savepoint, matching
   * better-sqlite3's nested-transaction behaviour.
   */
  function transaction(fn) {
    const run = async (...args) => {
      const outer = transactionStore.getStore();
      if (outer) {
        await outer.query('savepoint wa_nested');
        try {
          const result = await fn(...args);
          await outer.query('release savepoint wa_nested');
          return result;
        } catch (error) {
          await outer.query('rollback to savepoint wa_nested').catch(() => {});
          throw error;
        }
      }
      const client = await pool.connect();
      try {
        await client.query('begin');
        const result = await transactionStore.run(client, () => fn(...args));
        await client.query('commit');
        return result;
      } catch (error) {
        await client.query('rollback').catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    };
    // Compatibility with better-sqlite3's tx.immediate(); Postgres has no
    // such mode (the caller's SQL decides the locking).
    run.immediate = run;
    return run;
  }

  return { pool, prepare, exec, transaction };
}

/** Default instance on the process-wide pool (see src/pg.js). */
export const db = createDb(defaultPool);
