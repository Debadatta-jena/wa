// Async data API used by ported modules during the SQLite -> PostgreSQL port.
//
//   DATABASE_URL set   -> PostgreSQL (src/db-pg.js, production)
//   DATABASE_URL unset -> promise wrapper over the SQLite instance (dev/tests)
//
// The SQLite wrapper reuses the *same* better-sqlite3 connection as the
// unported modules, so a half-ported process still sees one database. It also
// serialises operations: SQLite has a single connection and one transaction at
// a time, so concurrent requests must not interleave statements inside someone
// else's transaction. Postgres gets that isolation from real connections.
import { AsyncLocalStorage } from 'node:async_hooks';

function wrapSqlite(sqlite) {
  const transactionDepth = new AsyncLocalStorage();
  let queue = Promise.resolve();

  // Run tasks one at a time; a rejected task must not break the chain.
  const serialize = (task) => {
    const run = queue.then(task, task);
    queue = run.then(
      () => {},
      () => {},
    );
    return run;
  };
  // Inside a transaction the connection is already held by this context.
  const operation = (task) => (transactionDepth.getStore() ? task() : serialize(task));

  const prepare = (sql) => {
    const statement = sqlite.prepare(sql);
    return {
      get: (...params) => operation(async () => statement.get(...params)),
      all: (...params) => operation(async () => statement.all(...params)),
      run: (...params) => operation(async () => statement.run(...params)),
    };
  };

  const exec = (sql) => operation(async () => sqlite.exec(sql));

  const transaction = (fn) => (...args) => {
    const depth = transactionDepth.getStore() ?? 0;
    const run = async () => {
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
    return depth > 0 ? run() : serialize(run);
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
