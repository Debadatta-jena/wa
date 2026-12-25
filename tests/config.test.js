import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkEnv } from '../src/config.js';

test('development only warns about missing secrets', () => {
  const { errors, warnings } = checkEnv({ NODE_ENV: 'development' });
  assert.deepEqual(errors, []);
  assert.ok(warnings.some((w) => w.includes('ADMIN_KEY')));
  assert.ok(warnings.some((w) => w.includes('VERIFY_TOKEN')));
});

test('production refuses to boot with missing secrets', () => {
  const { errors } = checkEnv({ NODE_ENV: 'production' });
  assert.ok(errors.some((e) => e.includes('ADMIN_KEY')));
  assert.ok(errors.some((e) => e.includes('VERIFY_TOKEN')));
  assert.ok(errors.some((e) => e.includes('APP_SECRET')));
});

test('production refuses placeholders and short secrets', () => {
  const { errors } = checkEnv({
    NODE_ENV: 'production',
    ADMIN_KEY: 'change-me',
    VERIFY_TOKEN: 'short',
    APP_SECRET: 'another-placeholder',
  });
  assert.ok(errors.some((e) => e.includes('ADMIN_KEY')));
  assert.ok(errors.some((e) => e.includes('VERIFY_TOKEN')));
});

test('production accepts strong secrets', () => {
  const { errors } = checkEnv({
    NODE_ENV: 'production',
    ADMIN_KEY: 'a'.repeat(32),
    VERIFY_TOKEN: 'b'.repeat(32),
    APP_SECRET: 'c'.repeat(32),
    WA_TOKEN: 'token',
    DATA_ENCRYPTION_KEY: 'd'.repeat(64),
    DATABASE_URL: 'postgres://wa_bot:secret@db:5432/wa_bot',
  });
  assert.deepEqual(errors, []);
});

test('production requires a PostgreSQL DATABASE_URL', () => {
  const base = {
    NODE_ENV: 'production',
    ADMIN_KEY: 'a'.repeat(32),
    VERIFY_TOKEN: 'b'.repeat(32),
    APP_SECRET: 'c'.repeat(32),
    DATA_ENCRYPTION_KEY: 'd'.repeat(64),
  };
  const missing = checkEnv(base);
  assert.ok(missing.errors.some((e) => e.includes('DATABASE_URL')));
  const sqliteFile = checkEnv({ ...base, DATABASE_URL: 'file:./data.db' });
  assert.ok(sqliteFile.errors.some((e) => e.includes('postgres://')));
  const ok = checkEnv({ ...base, DATABASE_URL: 'postgresql://wa_bot:secret@db:5432/wa_bot' });
  assert.deepEqual(ok.errors, []);
  // SQLite (DATABASE_URL unset) stays the local development default.
  const dev = checkEnv({ NODE_ENV: 'development' });
  assert.deepEqual(dev.errors, []);
});

test('production requires a valid DATA_ENCRYPTION_KEY', () => {
  const base = {
    NODE_ENV: 'production',
    ADMIN_KEY: 'a'.repeat(32),
    VERIFY_TOKEN: 'b'.repeat(32),
    APP_SECRET: 'c'.repeat(32),
    DATABASE_URL: 'postgres://wa_bot:secret@db:5432/wa_bot',
  };
  const missing = checkEnv(base);
  assert.ok(missing.errors.some((e) => e.includes('DATA_ENCRYPTION_KEY')));
  const short = checkEnv({ ...base, DATA_ENCRYPTION_KEY: 'too-short' });
  assert.ok(short.errors.some((e) => e.includes('DATA_ENCRYPTION_KEY')));
  const ok = checkEnv({ ...base, DATA_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64') });
  assert.deepEqual(ok.errors, []);
});
