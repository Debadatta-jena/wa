// Async data API used by every module.
//
//   DATABASE_URL set   -> PostgreSQL (src/db-pg.js, production)
//   DATABASE_URL unset -> promise wrapper over the SQLite instance (dev/tests)
//
// SQLite is still the zero-config default for local development and tests: the
// wrapper reuses the same better-sqlite3 connection as src/db.js and executes
// statements eagerly (they are synchronous anyway) before resolving, so callers
// that forget an `await` behave the same as they always did. PostgreSQL gets
// real async I/O and transaction isolation from pooled connections.
import { AsyncLocalStorage } from 'node:async_hooks';

function wrapSqlite(sqlite) {
  const transactionDepth = new AsyncLocalStorage();

  // better-sqlite3 is synchronous, so each statement runs *eagerly* and the
  // promise is already settled. That keeps the synchronous data-layer
  // semantics for any fire-and-forget caller (a queued promise would let a
  // later sync statement run first) while awaited code sees the same result.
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
  const close = async () => sqlite.close();

  return { prepare, exec, transaction, lock, close };
}

async function createDb() {
  if (process.env.DATABASE_URL) {
    const { db } = await import('./db-pg.js');
    return db;
  }
  const { default: sqlite } = await import('./db.js');
  return wrapSqlite(sqlite);
}

export default await createDb();
