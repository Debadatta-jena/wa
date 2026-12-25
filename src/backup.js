// Verified online backups.
//
// Production (DATABASE_URL set): PostgreSQL custom-format dump via pg_dump,
// then a restore drill into a throwaway database (created and dropped with the
// same credentials). The drill actually restores the dump and counts the core
// tables, so a backup that cannot be restored fails the run. If the database
// role lacks CREATEDB the drill is skipped and reported as such; the archive
// is still listed with pg_restore and core table data entries are checked.
// Set BACKUP_VERIFY_DATABASE_URL to restore into an existing scratch database,
// or BACKUP_RESTORE_DRILL=0 to explicitly skip the restore drill.
//
// Development/CI (DATABASE_URL unset): SQLite VACUUM INTO snapshot, re-opened
// read-only with `pragma integrity_check` and core table counts.
//
// BACKUP_UPLOAD_CMD optionally copies each verified file off the box; `{file}`
// is replaced with the snapshot path and split into argv (never via a shell).
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import Database from 'better-sqlite3';
import pg from 'pg';
import db from './db-async.js';

const CORE_TABLES = ['businesses', 'bookings', 'contacts', 'messages'];
const dir = process.env.BACKUP_DIR || 'backups';
const keep = Math.max(1, Number(process.env.BACKUP_KEEP) || 7);
const databaseUrl = process.env.DATABASE_URL;
const backend = databaseUrl ? 'postgres' : 'sqlite';

fs.mkdirSync(dir, { recursive: true });

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const file = path.join(dir, `wa-bot-${stamp}.${backend === 'postgres' ? 'dump' : 'db'}`);

function tool(name, envName) {
  const explicit = process.env[envName]?.trim();
  if (explicit) return explicit;
  const bin = process.env.PG_BIN?.trim();
  if (bin) return path.join(bin, process.platform === 'win32' ? `${name}.exe` : name);
  return name;
}

function withDatabase(url, name) {
  const parsed = new URL(url);
  parsed.pathname = `/${name}`;
  return parsed.toString();
}

function verifySqlite(snapshot) {
  const copy = new Database(snapshot, { readonly: true, fileMustExist: true });
  try {
    const integrity = copy.pragma('integrity_check', { simple: true });
    if (integrity !== 'ok') throw new Error(`integrity_check failed: ${integrity}`);
    const counts = {};
    for (const table of CORE_TABLES) {
      counts[table] = copy.prepare(`select count(*) as c from ${table}`).get().c;
    }
    return counts;
  } finally {
    copy.close();
  }
}

function archiveTables(archive) {
  const pgRestore = tool('pg_restore', 'PG_RESTORE');
  const toc = execFileSync(pgRestore, ['--list', archive], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  for (const table of CORE_TABLES) {
    const tableLine = new RegExp(`\\bTABLE public ${table}\\b`);
    const dataLine = new RegExp(`\\bTABLE DATA public ${table}\\b`);
    if (!tableLine.test(toc) || !dataLine.test(toc)) {
      throw new Error(`backup archive is missing table or data for ${table}`);
    }
  }
}

/**
 * Restore the archive into a throwaway database and count core tables.
 * Returns { restored: true, counts } on success, or { restored: false, skipped }
 * when the role/database cannot host a scratch database.
 */
async function restoreDrill(archive) {
  if (process.env.BACKUP_RESTORE_DRILL === '0') {
    return { restored: false, skipped: 'disabled by BACKUP_RESTORE_DRILL=0' };
  }
  const provided = process.env.BACKUP_VERIFY_DATABASE_URL?.trim();
  const scratchName = `wa_bot_restore_${Date.now()}`;
  let admin = null;
  let scratch = null;
  let targetUrl = provided || withDatabase(databaseUrl, scratchName);

  if (!provided) {
    const maintenanceUrl = process.env.BACKUP_VERIFY_MAINTENANCE_URL?.trim() || withDatabase(databaseUrl, 'postgres');
    admin = new pg.Client({ connectionString: maintenanceUrl });
    try {
      await admin.connect();
    } catch (err) {
      await admin.end().catch(() => {});
      return { restored: false, skipped: `cannot connect for restore drill: ${err.message}` };
    }
    try {
      await admin.query(`create database ${scratchName}`);
    } catch (err) {
      await admin.end().catch(() => {});
      const code = err?.code;
      if (code === '42501' || code === '3D000' || /permission denied|not authorized|must be owner/i.test(String(err.message))) {
        return { restored: false, skipped: `create database not permitted: ${err.message}` };
      }
      throw err;
    }
  }

  try {
    const restoreArgs = ['--no-owner', '--no-privileges', '--single-transaction', '--exit-on-error'];
    if (provided) restoreArgs.push('--clean', '--if-exists');
    restoreArgs.push('--dbname', targetUrl, archive);
    execFileSync(tool('pg_restore', 'PG_RESTORE'), restoreArgs, {
      stdio: ['ignore', 'pipe', 'inherit'],
      maxBuffer: 64 * 1024 * 1024,
    });
    scratch = new pg.Client({ connectionString: targetUrl });
    await scratch.connect();
    const counts = {};
    for (const table of CORE_TABLES) {
      counts[table] = (await scratch.query(`select count(*)::int as c from ${table}`)).rows[0].c;
    }
    return { restored: true, counts };
  } finally {
    await scratch?.end().catch(() => {});
    if (admin) {
      // Always drop the throwaway database, even after a failed restore.
      await admin.query(`drop database if exists ${scratchName} with (force)`).catch((err) => {
        console.error(`warning: could not drop restore-drill database ${scratchName}: ${err.message}`);
      });
      await admin.end().catch(() => {});
    }
  }
}

let counts;
let restored = false;
let skipped = null;

if (backend === 'postgres') {
  execFileSync(
    tool('pg_dump', 'PG_DUMP'),
    ['--format=custom', '--no-owner', '--no-privileges', '--file', file, '--dbname', databaseUrl],
    { stdio: ['ignore', 'pipe', 'inherit'] },
  );
  archiveTables(file);
  const drill = await restoreDrill(file);
  restored = drill.restored;
  skipped = drill.skipped ?? null;
  counts = drill.counts ?? null;
} else {
  await db.exec(`vacuum into '${file.replace(/'/g, "''")}'`);
  counts = verifySqlite(file);
}

// --- optional off-site copy: the command receives the snapshot path --------
const upload = process.env.BACKUP_UPLOAD_CMD?.trim();
let uploaded = false;
if (upload) {
  // No shell: the template is split into argv, so a snapshot path with spaces
  // is passed as one argument and never interpreted as a command.
  const argv = upload
    .replaceAll('{file}', file)
    .match(/"[^"]*"|\S+/g)
    .map((part) => part.replace(/^"|"$/g, ''));
  execFileSync(argv[0], argv.slice(1), { stdio: 'inherit' });
  uploaded = true;
}

const files = fs
  .readdirSync(dir)
  .filter((name) => /^wa-bot-.*\.(db|dump)$/.test(name))
  .sort();

for (const old of files.slice(0, Math.max(0, files.length - keep))) {
  fs.unlinkSync(path.join(dir, old));
}

const size = fs.statSync(file).size;
const sizeText = `${(size / 1024).toFixed(1)} KB`;
let verification;
if (backend === 'postgres') {
  verification = restored
    ? `restored and verified: ${counts.businesses} business(es), ${counts.bookings} bookings, ${counts.contacts} contacts, ${counts.messages} messages`
    : `archive verified, restore drill skipped (${skipped})`;
} else {
  verification = `verified: ${counts.businesses} business(es), ${counts.bookings} bookings, ${counts.contacts} contacts, ${counts.messages} messages`;
}
console.log(
  `backup written: ${file} (${sizeText}), ${verification}, ` +
    `keeping ${Math.min(files.length, keep)}${uploaded ? ', copied off-site' : ''}`,
);

await db.close?.();
