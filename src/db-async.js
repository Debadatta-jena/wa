// Async data API used by ported modules during the SQLite -> PostgreSQL port.
//
//   DATABASE_URL set   -> PostgreSQL (src/db-pg.js, production)
//   DATABASE_URL unset -> promise wrapper over the SQLite instance (dev/tests)
//
// The SQLite wrapper reuses the *same* better-sqlite3 connection as the
// unported modules, so a half-ported process still sees one database, and it
// executes statements eagerly (they are synchronous anyway) so ordering stays
// identical for callers that have not been ported yet. Postgres gets real
// isolation from separate connections.
import { AsyncLocalStorage } from 'node:async_hooks';

function wrapSqlite(sqlite) {
  const transactionDepth = new AsyncLocalStorage();

  // better-sqlite3 is synchronous, so each statement runs *eagerly* and the
  // promise is already settled. That preserves the ordering of not-yet-ported
  // synchronous callers (a queued promise would let a later sync statement run
  // first) while ported code simply awaits the same result.
  // `async` wrappers still run the statement eagerly (no await inside), but a
  // thrown SQLite error becomes a rejected promise like the Postgres driver.
  const prepare = (sql) => {
    const statement = sqlite.prepare(sql);
    return {
      get: async (...params) => statement.get(...params),
      all: async (...params) => statement.all(...params),
      run: async (...params) => statement.run(...params),
    };
  };

  const exec = async (sql) => sqlite.exec(sql);

  const transaction = (fn) => {
    const run = async (...args) => {
      const depth = transactionDepth.getStore() ?? 0;
      const nested = depth > 0;
      sqlite.exec(nested ? 'savepoint wa_nested' : 'begin immediate');
      try {
        const result = await transactionDepth.run(depth + 1, () => fn(...args));
        sqlite.exec(nested ? 'release savepoint wa_nested' : 'commit');
        return result;
      } catch (error) {
        if (nested) {
          // ROLLBACK TO keeps the savepoint; release it explicitly.
          sqlite.exec('rollback to savepoint wa_nested');
          sqlite.exec('release savepoint wa_nested');
        } else {
          sqlite.exec('rollback');
        }
        throw error;
      }
    };
    // better-sqlite3 callers use tx.immediate(); it is the same here because the
    // transaction already takes the write lock up front.
    run.immediate = run;
    return run;
  };

  // The immediate transaction already takes the write lock; same contract as
  // the Postgres advisory lock.
  const lock = async () => {};

  return { prepare, exec, transaction, lock };
}

async function createDb() {
  if (process.env.DATABASE_URL) {
    // The port is not finished: half the modules still write to SQLite, so
    // running on Postgres now would split state across two databases.
    // Flip PG_PORT_COMPLETE=1 at cutover (and remove this guard).
    if (process.env.PG_PORT_COMPLETE !== '1') {
      throw new Error(
        'DATABASE_URL is set but the PostgreSQL port is incomplete. Unset DATABASE_URL to run on SQLite, or set PG_PORT_COMPLETE=1 after the cutover.',
      );
    }
    const { db } = await import('./db-pg.js');
    return db;
  }
  const { default: sqlite } = await import('./db.js');
  return wrapSqlite(sqlite);
}

export default await createDb();
