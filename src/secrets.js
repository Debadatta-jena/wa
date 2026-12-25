// Envelope-style encryption for tenant secrets stored in the database
// (WhatsApp access tokens, Meta app secrets, per-tenant webhook verify tokens).
//
// Values are encrypted with AES-256-GCM using DATA_ENCRYPTION_KEY (32 bytes as
// hex or base64). The stored format is:
//   enc:v1:<iv base64url>:<auth tag base64url>:<ciphertext base64url>
// Legacy plaintext values (no `enc:v1:` prefix) pass through decryptSecret so
// existing databases keep working. Startup re-encrypts them in place: src/db.js
// does it on SQLite boot, scripts/postgres-init.js and the server do it for
// PostgreSQL.
import crypto from 'node:crypto';

export const ENC_PREFIX = 'enc:v1:';
// Development-only fallback so local runs and tests work without extra setup.
// Production refuses to boot without a real DATA_ENCRYPTION_KEY (see config.js).
const DEV_FALLBACK_KEY = crypto.createHash('sha256').update('wa-bot-development-fallback-key').digest();

/** True if the value looks like a usable 32-byte DATA_ENCRYPTION_KEY (hex or base64). */
export function isValidEncryptionKey(value) {
  if (typeof value !== 'string' || !value.trim()) return false;
  const raw = value.trim();
  if (/^[0-9a-fA-F]{64}$/.test(raw)) return true;
  try {
    const buf = Buffer.from(raw, 'base64');
    return buf.length === 32;
  } catch {
    return false;
  }
}

function loadKey(env = process.env) {
  const raw = env.DATA_ENCRYPTION_KEY?.trim();
  if (raw) {
    if (/^[0-9a-fA-F]{64}$/.test(raw)) return Buffer.from(raw, 'hex');
    const buf = Buffer.from(raw, 'base64');
    if (buf.length === 32) return buf;
    throw new Error('DATA_ENCRYPTION_KEY must be 32 bytes (64 hex characters or base64)');
  }
  if (env.NODE_ENV === 'production') {
    throw new Error('DATA_ENCRYPTION_KEY is required to encrypt tenant secrets in production');
  }
  return DEV_FALLBACK_KEY;
}

export function isEncrypted(value) {
  return typeof value === 'string' && value.startsWith(ENC_PREFIX);
}

/** Encrypt a plaintext secret. Empty/null values are returned as null. */
export function encryptSecret(plain, env = process.env) {
  if (plain === null || plain === undefined || plain === '') return null;
  const text = String(plain);
  if (isEncrypted(text)) return text; // already encrypted, do not double-wrap
  const key = loadKey(env);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${ENC_PREFIX}${iv.toString('base64url')}:${tag.toString('base64url')}:${ciphertext.toString('base64url')}`;
}

/**
 * Decrypt a stored secret. Plaintext legacy values pass through unchanged.
 * Returns null when an encrypted value cannot be decrypted (wrong/missing key,
 * tampered data) so callers fail closed instead of sending with garbage.
 */
export function decryptSecret(stored, env = process.env) {
  if (stored === null || stored === undefined || stored === '') return null;
  const value = String(stored);
  if (!isEncrypted(value)) return value;
  try {
    const [ivRaw, tagRaw, dataRaw, ...rest] = value.slice(ENC_PREFIX.length).split(':');
    if (!ivRaw || !tagRaw || dataRaw === undefined || rest.length) return null;
    const key = loadKey(env);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivRaw, 'base64url'));
    decipher.setAuthTag(Buffer.from(tagRaw, 'base64url'));
    const plain = Buffer.concat([decipher.update(Buffer.from(dataRaw, 'base64url')), decipher.final()]);
    return plain.toString('utf8');
  } catch {
    return null;
  }
}

/** Last 4 visible characters for a safe UI hint, never the full secret. */
export function secretHint(stored, env = process.env) {
  const plain = decryptSecret(stored, env);
  if (!plain) return null;
  return plain.length <= 4 ? '••••' : `••••${plain.slice(-4)}`;
}
