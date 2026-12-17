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
  const prepare = (sql) => {
    const statement = sqlite.prepare(sql);
    return {
      get: (...params) => Promise.resolve(statement.get(...params)),
      all: (...params) => Promise.resolve(statement.all(...params)),
      run: (...params) => Promise.resolve(statement.run(...params)),
    };
  };

  const exec = (sql) => Promise.resolve(sqlite.exec(sql));

  const transaction = (fn) => async (...args) => {
    const depth = transactionDepth.getStore() ?? 0;
    const nested = depth > 0;
    sqlite.exec(nested ? 'savepoint wa_nested' : 'begin');
    try {
      const result = await transactionDepth.run(depth + 1, () => fn(...args));
      sqlite.exec(nested ? 'release savepoint wa_nested' : 'commit');
      return result;
    } catch (error) {
      sqlite.exec(nested ? 'rollback to savepoint wa_nested' : 'rollback');
      throw error;
    }
  };

  return { prepare, exec, transaction };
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
