// The async PostgreSQL data layer against a real server.
//
// Needs a PostgreSQL to talk to; skipped otherwise (CI has no Postgres service):
//   $env:TEST_DATABASE_URL='postgres://wa_bot:0000@127.0.0.1:5432/wa_bot'; npm test
//
// Each run creates a throwaway schema, applies db/postgres/schema.sql there and
// drops it afterwards - the migrated data in the default schema is untouched.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const url = process.env.TEST_DATABASE_URL;

const { test, before, after } = await import('node:test');
const assert = (await import('node:assert/strict')).default;
const pg = (await import('pg')).default;
const { createDb, toPgPlaceholders } = await import('../src/db-pg.js');

const skip = url ? false : 'TEST_DATABASE_URL is not set';
const schema = `wa_test_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
let pool;
let db;
let schemaReady = false;

before(async () => {
  if (!url) return;
  const admin = new pg.Client({ connectionString: url });
  await admin.connect();
  await admin.query(`create schema ${schema}`);
  await admin.end();

  // Every pooled connection starts in the throwaway schema.
  pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });
  db = createDb(pool);

  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  await db.exec(fs.readFileSync(path.join(root, 'db', 'postgres', 'schema.sql'), 'utf8'));
  schemaReady = true;
});

after(async () => {
  if (!schemaReady) return;
  await pool.end();
  const admin = new pg.Client({ connectionString: url });
  await admin.connect();
  await admin.query(`drop schema ${schema} cascade`);
  await admin.end();
});

test('placeholders are rewritten outside strings and comments', () => {
  assert.equal(
    toPgPlaceholders('select * from t where a=? and b=?'),
    'select * from t where a=$1 and b=$2',
  );
  assert.equal(
    toPgPlaceholders("select '?' as q, ? as v -- ? stays a comment"),
    "select '?' as q, $1 as v -- ? stays a comment",
  );
  assert.equal(toPgPlaceholders("select 'it''s ?', ? /* ? */"), "select 'it''s ?', $1 /* ? */");
  assert.equal(toPgPlaceholders('select "weird?column", ? from t'), 'select "weird?column", $1 from t');
});

test('prepare() keeps the SQLite shape: get, all, run with lastInsertRowid', { skip }, async () => {
  const inserted = await db
    .prepare('insert into businesses(name, phone_number_id, created_at) values(?,?,?) returning id')
    .run('Pg Salon', 'pg_pn_1', Date.now());
  assert.equal(inserted.changes, 1);
  assert.ok(inserted.lastInsertRowid > 0);

  const row = await db.prepare('select * from businesses where id=?').get(inserted.lastInsertRowid);
  assert.equal(row.name, 'Pg Salon');
  assert.equal(row.phone_number_id, 'pg_pn_1');

  const rows = await db.prepare('select * from businesses order by id').all();
  assert.ok(rows.length >= 1);
  assert.equal(await db.prepare('select * from businesses where id=?').get(999999), undefined);
});

test('a transaction commits or rolls back atomically', { skip }, async () => {
  const commit = db.transaction(async () => {
    await db.prepare("insert into businesses(name, phone_number_id) values('Committed','pg_pn_2')").run();
    return 'done';
  });
  assert.equal(await commit(), 'done');
  assert.ok(await db.prepare("select * from businesses where phone_number_id='pg_pn_2'").get());

  const rollback = db.transaction(async () => {
    await db.prepare("insert into businesses(name, phone_number_id) values('Rolled back','pg_pn_3')").run();
    throw new Error('boom');
  });
  await assert.rejects(rollback(), /boom/);
  assert.equal(await db.prepare("select * from businesses where phone_number_id='pg_pn_3'").get(), undefined);
});

test('nested transactions use savepoints', { skip }, async () => {
  await db.transaction(async () => {
    await db.prepare("insert into businesses(name, phone_number_id) values('Outer','pg_pn_4')").run();
    const inner = db.transaction(async () => {
      await db.prepare("insert into businesses(name, phone_number_id) values('Inner','pg_pn_5')").run();
      throw new Error('inner failed');
    });
    await assert.rejects(inner(), /inner failed/);
  })();

  assert.ok(await db.prepare("select * from businesses where phone_number_id='pg_pn_4'").get());
  assert.equal(await db.prepare("select * from businesses where phone_number_id='pg_pn_5'").get(), undefined);
});
