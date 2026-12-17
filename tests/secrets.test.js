// Tenant secret envelope encryption (AES-256-GCM) and legacy fallbacks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

import {
  decryptSecret,
  encryptSecret,
  isEncrypted,
  isValidEncryptionKey,
  secretHint,
  ENC_PREFIX,
} from '../src/secrets.js';

const KEY = crypto.randomBytes(32).toString('hex');
const ENV = { DATA_ENCRYPTION_KEY: KEY };

test('encrypts and decrypts with AES-256-GCM using a hex key', () => {
  const stored = encryptSecret('EAAB-secret-token-1234', ENV);
  assert.ok(stored.startsWith(ENC_PREFIX));
  assert.ok(!stored.includes('EAAB-secret-token-1234'));
  assert.equal(isEncrypted(stored), true);
  assert.equal(decryptSecret(stored, ENV), 'EAAB-secret-token-1234');
});

test('base64 keys are accepted and ciphertext is randomised', () => {
  const env = { DATA_ENCRYPTION_KEY: crypto.randomBytes(32).toString('base64') };
  const a = encryptSecret('same-value', env);
  const b = encryptSecret('same-value', env);
  assert.notEqual(a, b);
  assert.equal(decryptSecret(a, env), 'same-value');
  assert.equal(decryptSecret(b, env), 'same-value');
});

test('already-encrypted values are not double-wrapped', () => {
  const once = encryptSecret('token', ENV);
  assert.equal(encryptSecret(once, ENV), once);
  assert.equal(decryptSecret(once, ENV), 'token');
});

test('empty values stay null', () => {
  assert.equal(encryptSecret(null, ENV), null);
  assert.equal(encryptSecret('', ENV), null);
  assert.equal(decryptSecret(null, ENV), null);
  assert.equal(decryptSecret('', ENV), null);
  assert.equal(secretHint(null, ENV), null);
});

test('legacy plaintext passes through decrypt so existing rows keep working', () => {
  assert.equal(decryptSecret('plain-legacy-token', ENV), 'plain-legacy-token');
  assert.equal(secretHint('plain-legacy-token', ENV), '••••oken');
});

test('wrong key, tampering and malformed values fail closed with null', () => {
  const stored = encryptSecret('super-secret', ENV);
  const wrongKey = { DATA_ENCRYPTION_KEY: crypto.randomBytes(32).toString('hex') };
  assert.equal(decryptSecret(stored, wrongKey), null);
  const parts = stored.slice(ENC_PREFIX.length).split(':');
  const tampered = `${ENC_PREFIX}${parts[0]}:${parts[1]}:${Buffer.from('other').toString('base64url')}`;
  assert.equal(decryptSecret(tampered, ENV), null);
  assert.equal(decryptSecret(`${ENC_PREFIX}garbage`, ENV), null);
  assert.equal(secretHint(stored, wrongKey), null);
});

test('short values are fully masked in hints', () => {
  assert.equal(secretHint(encryptSecret('abcd', ENV), ENV), '••••');
  assert.equal(secretHint(encryptSecret('abcde', ENV), ENV), '••••bcde');
});

test('encryption key validation accepts 32-byte hex/base64 and rejects the rest', () => {
  assert.equal(isValidEncryptionKey(KEY), true);
  assert.equal(isValidEncryptionKey(crypto.randomBytes(32).toString('base64')), true);
  assert.equal(isValidEncryptionKey('too-short'), false);
  assert.equal(isValidEncryptionKey(''), false);
  assert.equal(isValidEncryptionKey('z'.repeat(64)), false);
  assert.equal(isValidEncryptionKey(null), false);
});

test('production without a key throws instead of using the dev fallback', () => {
  assert.throws(() => encryptSecret('token', { NODE_ENV: 'production' }), /DATA_ENCRYPTION_KEY/);
  assert.throws(
    () => encryptSecret('token', { NODE_ENV: 'production', DATA_ENCRYPTION_KEY: 'nope' }),
    /DATA_ENCRYPTION_KEY/,
  );
});
