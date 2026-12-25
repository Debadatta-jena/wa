// PostgreSQL test harness, loaded once per test file via `--import`.
//
// When TEST_DATABASE_URL is set the data layer runs against PostgreSQL in a
// throwaway schema (created here, migrated from db/postgres/schema.sql, dropped
// after the file's tests). The default schema in that database is untouched.
// Without TEST_DATABASE_URL tests run on SQLite as before.
//
// Each test file is its own process, so keep the pool small: the full suite
// runs many files side by side and every file has its own pool.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const baseUrl = process.env.TEST_DATABASE_URL;

// `npm run test:postgres` must fail closed when TEST_DATABASE_URL is missing
// rather than silently re-running the SQLite suite.
if (process.env.npm_lifecycle_event === 'test:postgres' && !baseUrl) {
  throw new Error(
    'TEST_DATABASE_URL must be set for npm run test:postgres (e.g. postgres://wa_bot:...@127.0.0.1:5432/wa_bot)',
  );
}

if (baseUrl) {
  process.env.PG_POOL_MAX ||= '4';
  const pg = (await import('pg')).default;
  const schema = `wa_test_${process.pid}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

  const admin = new pg.Client({ connectionString: baseUrl });
  await admin.connect();
  await admin.query(`create schema ${schema}`);
  await admin.end();

  const url = new URL(baseUrl);
  url.searchParams.set('options', `-c search_path=${schema}`);
  process.env.DATABASE_URL = url.toString();

  const { default: db } = await import('../src/db-async.js');
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  await db.exec(fs.readFileSync(path.join(root, 'db', 'postgres', 'schema.sql'), 'utf8'));

  let cleaned = false;
  async function cleanup() {
    if (cleaned) return;
    cleaned = true;
    try {
      await db.close?.();
    } catch {
      /* pool already closed */
    }
    const client = new pg.Client({ connectionString: baseUrl });
    await client.connect();
    await client.query(`drop schema if exists ${schema} cascade`);
    await client.end();
  }

  const { after } = await import('node:test');
  after(cleanup);
  process.once('beforeExit', () => {
    cleanup().catch(() => {});
  });
}
