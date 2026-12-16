// Consistent online backup using SQLite VACUUM INTO (safe while the bot is running).
// For continuous replication in the cloud, run Litestream against the same file,
// or let BACKUP_UPLOAD_CMD copy each snapshot off the box.
//
// A backup nobody restored is not a backup: every run re-opens the snapshot,
// runs `pragma integrity_check` and counts the core tables before reporting
// success. Run it from cron so the first real restore happens before an outage.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import Database from 'better-sqlite3';
import db from './db.js';

const dir = process.env.BACKUP_DIR || 'backups';
const keep = Math.max(1, Number(process.env.BACKUP_KEEP) || 7);

fs.mkdirSync(dir, { recursive: true });

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const file = path.join(dir, `wa-bot-${stamp}.db`);

db.exec(`vacuum into '${file.replace(/'/g, "''")}'`);

// --- restore drill: open the snapshot as a separate database --------------
function verify(snapshot) {
  const copy = new Database(snapshot, { readonly: true, fileMustExist: true });
  try {
    const integrity = copy.pragma('integrity_check', { simple: true });
    if (integrity !== 'ok') throw new Error(`integrity_check failed: ${integrity}`);
    const counts = {};
    for (const table of ['businesses', 'bookings', 'contacts', 'messages']) {
      counts[table] = copy.prepare(`select count(*) as c from ${table}`).get().c;
    }
    return counts;
  } finally {
    copy.close();
  }
}

const counts = verify(file);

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
  .filter((name) => name.startsWith('wa-bot-') && name.endsWith('.db'))
  .sort();

for (const old of files.slice(0, Math.max(0, files.length - keep))) {
  fs.unlinkSync(path.join(dir, old));
}

const size = fs.statSync(file).size;
console.log(
  `backup written: ${file} (${(size / 1024).toFixed(1)} KB), ` +
    `verified: ${counts.businesses} business(es), ${counts.bookings} bookings, ` +
    `${counts.contacts} contacts, ${counts.messages} messages, ` +
    `keeping ${Math.min(files.length, keep)}${uploaded ? ', copied off-site' : ''}`,
);
