// Create the PostgreSQL schema and copy the local SQLite data into it.
//
//   npm run db:postgres
//
// Reads DB_PATH (default data.db) and DATABASE_URL (see .env.example). The
// schema is db/postgres/schema.sql. Rows are copied table by table inside one
// transaction with ON CONFLICT DO NOTHING, so a failed run changes nothing and
// a rerun is safe. It prints counts only - never row contents.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import Database from 'better-sqlite3';
import pg from 'pg';

import { DATABASE_URL } from '../src/pg.js';
import { normalizeLegacyData } from '../src/legacy-migrations.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sqlitePath = process.env.DB_PATH || 'data.db';
const schemaSql = fs.readFileSync(path.join(root, 'db', 'postgres', 'schema.sql'), 'utf8');

const sqlite = fs.existsSync(sqlitePath)
  ? new Database(sqlitePath, { readonly: true, fileMustExist: true })
  : null;
const sqliteTables = new Set(
  sqlite
    ? sqlite.prepare("select name from sqlite_master where type='table' and name not like 'sqlite_%'").all().map((row) => row.name)
    : [],
);

const client = new pg.Client({ connectionString: DATABASE_URL });
await client.connect();

try {
  await client.query(schemaSql);

  const { rows: tableRows } = await client.query(
    "select table_name from information_schema.tables where table_schema='public' and table_type='BASE TABLE' order by table_name",
  );

  let copied = 0;
  await client.query('begin');
  try {
    for (const { table_name: table } of tableRows) {
      if (!sqliteTables.has(table)) {
        console.log(`${table}: empty (not in the SQLite database)`);
        continue;
      }
      const { rows: columnRows } = await client.query(
        'select column_name from information_schema.columns where table_schema=$1 and table_name=$2 order by ordinal_position',
        ['public', table],
      );
      const pgColumns = columnRows.map((row) => row.column_name);
      const sqliteColumns = sqlite.prepare(`pragma table_info(${table})`).all().map((row) => row.name);
      const columns = pgColumns.filter((column) => sqliteColumns.includes(column));
      if (!columns.length) {
        console.log(`${table}: no shared columns, skipped`);
        continue;
      }

      const sourceRows = sqlite.prepare(`select ${columns.join(', ')} from ${table}`).all();
      if (sourceRows.length) {
        // Stay well below PostgreSQL's 65,535 bind-parameter limit.
        const chunkSize = Math.max(1, Math.min(500, Math.floor(60000 / columns.length)));
        const placeholders = columns.map((_, index) => `$${index + 1}`).join(', ');
        const insertSql = `insert into ${table}(${columns.join(', ')}) values(${placeholders}) on conflict do nothing`;
        for (let offset = 0; offset < sourceRows.length; offset += chunkSize) {
          const chunk = sourceRows.slice(offset, offset + chunkSize);
          for (const row of chunk) {
            await client.query(insertSql, columns.map((column) => row[column]));
          }
        }
      }

      // Identity columns with explicit ids need their sequence advanced.
      const hasId = pgColumns.includes('id');
      if (hasId) {
        const { rows: sequenceRows } = await client.query(
          `select pg_get_serial_sequence($1, 'id') as sequence`,
          [table],
        );
        const sequence = sequenceRows[0]?.sequence;
        if (sequence) {
          await client.query(
            `select setval($1::regclass, coalesce((select max(id) from ${table}), 1), (select max(id) from ${table}) is not null)`,
            [sequence],
          );
        }
      }

      const { rows: countRows } = await client.query(`select count(*)::int as c from ${table}`);
      copied += countRows[0].c;
      console.log(`${table}: ${sourceRows.length} rows in SQLite -> ${countRows[0].c} in PostgreSQL`);
    }
    await client.query('commit');
  } catch (error) {
    await client.query('rollback');
    throw error;
  }

  // Apply the legacy repairs SQLite normally does on boot (encrypt plaintext
  // tenant secrets, carry the old reminder flag, backfill slugs/timestamps).
  await normalizeLegacyData(client, { warn: (message) => console.warn(message) });

  console.log(`done: schema applied, ${copied} rows now in PostgreSQL (${DATABASE_URL.replace(/:[^:@/]+@/, ':***@')})`);
} finally {
  await client.end();
  sqlite?.close();
}
