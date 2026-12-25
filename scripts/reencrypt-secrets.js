// Re-encrypt stored tenant secrets under a new DATA_ENCRYPTION_KEY.
//
//   npm run reencrypt-secrets -- --from-fallback
//     decrypt with the development fallback key (used when no key was set)
//   npm run reencrypt-secrets -- --from-key <old-32-byte-key>
//     decrypt with an explicit old key (hex or base64)
//
// The target key is DATA_ENCRYPTION_KEY from the environment (.env). Values that
// cannot be decrypted abort the run before anything is written - never guess.
// Output reports counts only, never secret values.
import db from '../src/db-async.js';
import { decryptSecret, encryptSecret, isEncrypted, isValidEncryptionKey } from '../src/secrets.js';

function arg(name) {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] ?? '' : '';
}

const targetKey = String(process.env.DATA_ENCRYPTION_KEY ?? '').trim();
if (!isValidEncryptionKey(targetKey)) {
  console.error('DATA_ENCRYPTION_KEY must be set to the new 32-byte key (64 hex characters or base64).');
  process.exit(1);
}

const fromFallback = process.argv.includes('--from-fallback');
const fromKey = arg('from-key').trim();
if (!fromFallback && !fromKey) {
  console.error('choose the old key source: --from-fallback or --from-key <old key>');
  process.exit(1);
}
if (fromFallback && fromKey) {
  console.error('use either --from-fallback or --from-key, not both');
  process.exit(1);
}
if (fromKey && !isValidEncryptionKey(fromKey)) {
  console.error('--from-key must be a valid 32-byte key (64 hex characters or base64).');
  process.exit(1);
}

// loadKey() falls back to the dev key only outside production, so an empty key
// plus NODE_ENV=development is exactly the fallback used by local databases.
const oldEnv = fromFallback
  ? { ...process.env, DATA_ENCRYPTION_KEY: '', NODE_ENV: 'development' }
  : { ...process.env, DATA_ENCRYPTION_KEY: fromKey };
const newEnv = { ...process.env, DATA_ENCRYPTION_KEY: targetKey };

if (oldEnv.DATA_ENCRYPTION_KEY === newEnv.DATA_ENCRYPTION_KEY) {
  console.log('old and new keys are identical; nothing to do.');
  process.exit(0);
}

const targets = [
  { table: 'businesses', column: 'wa_token' },
  { table: 'businesses', column: 'app_secret_enc' },
  { table: 'businesses', column: 'webhook_verify_token' },
  { table: 'users', column: 'totp_secret_enc' },
];

// --- pass 1: verify everything decrypts, write nothing ---------------------
const plan = [];
const problems = [];
for (const { table, column } of targets) {
  const rows = await db
    .prepare(`select id, ${column} as value from ${table} where ${column} is not null and ${column} <> ''`)
    .all();
  for (const row of rows) {
    if (!isEncrypted(row.value)) continue; // legacy plaintext is handled by db.js on boot
    const plain = decryptSecret(row.value, oldEnv);
    if (plain === null) {
      problems.push(`${table}.${column} id=${row.id}`);
      continue;
    }
    plan.push({ table, column, id: row.id, value: encryptSecret(plain, newEnv) });
  }
}

if (problems.length) {
  console.error('Could not decrypt these values with the old key - nothing was changed:');
  for (const problem of problems) console.error(`  ${problem}`);
  console.error('Check the key source (--from-fallback or --from-key) and run again.');
  process.exit(1);
}

if (!plan.length) {
  console.log('No encrypted secrets found; nothing to do.');
  process.exit(0);
}

// --- pass 2: write the re-encrypted values in one transaction --------------
const tx = db.transaction(async () => {
  for (const item of plan) {
    await db.prepare(`update ${item.table} set ${item.column}=? where id=?`).run(item.value, item.id);
  }
});
await tx();
await db.close?.();

const counts = {};
for (const item of plan) {
  const key = `${item.table}.${item.column}`;
  counts[key] = (counts[key] ?? 0) + 1;
}
console.log('Re-encrypted under the new DATA_ENCRYPTION_KEY:');
for (const [key, count] of Object.entries(counts)) console.log(`  ${key}: ${count}`);
console.log('Keep the new key in your secret manager and restart the app.');
