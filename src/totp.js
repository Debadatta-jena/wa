// RFC 6238 TOTP + recovery codes, zero external dependencies.
// Secrets are base32 (RFC 4648) and stored encrypted by the caller.
import crypto from 'node:crypto';

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(buffer) {
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of Buffer.from(buffer)) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) output += BASE32[(value << (5 - bits)) & 31];
  return output;
}

export function base32Decode(text) {
  const clean = String(text ?? '')
    .toUpperCase()
    .replace(/[\s=-]+/g, '');
  let bits = 0;
  let value = 0;
  const bytes = [];
  for (const char of clean) {
    const index = BASE32.indexOf(char);
    if (index === -1) throw new Error('invalid base32 character');
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

/** 160-bit secret (recommended by RFC 4226), base32 encoded. */
export function generateTotpSecret(bytes = 20) {
  return base32Encode(crypto.randomBytes(bytes));
}

/** HOTP value for an explicit counter. */
export function hotp(secret, counter, { digits = 6 } = {}) {
  if (!Number.isInteger(counter) || counter < 0) throw new Error('invalid counter');
  const key = base32Decode(secret);
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const digest = crypto.createHmac('sha1', key).update(message).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const binary =
    ((digest[offset] & 0x7f) << 24) |
    ((digest[offset + 1] & 0xff) << 16) |
    ((digest[offset + 2] & 0xff) << 8) |
    (digest[offset + 3] & 0xff);
  return String(binary % 10 ** digits).padStart(digits, '0');
}

export function totpCounter(now = Date.now(), step = 30) {
  return Math.floor(now / 1000 / step);
}

/** Current TOTP code for a secret (used in tests / utilities). */
export function totp(secret, { now = Date.now(), step = 30, digits = 6 } = {}) {
  return hotp(secret, totpCounter(now, step), { digits });
}

function safeCodeEqual(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

/**
 * Verify a TOTP code allowing +/- `window` time steps (clock drift).
 * Returns { ok, step } where step is the matched time-step counter.
 */
export function verifyTotp(secret, code, { now = Date.now(), step = 30, digits = 6, window = 1 } = {}) {
  const clean = String(code ?? '').replace(/[\s-]/g, '');
  if (!/^\d{6,8}$/.test(clean) || clean.length !== digits) return { ok: false, step: null };
  const current = totpCounter(now, step);
  for (let offset = -window; offset <= window; offset += 1) {
    const candidateStep = current + offset;
    if (candidateStep < 0) continue;
    const expected = hotp(secret, candidateStep, { digits });
    if (safeCodeEqual(clean, expected)) return { ok: true, step: candidateStep };
  }
  return { ok: false, step: null };
}

export function otpauthUrl({ secret, account, issuer = 'WhatsApp Booking Bot', digits = 6, step = 30 }) {
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(account || 'account')}`;
  const params = new URLSearchParams({
    secret,
    issuer,
    algorithm: 'SHA1',
    digits: String(digits),
    period: String(step),
  });
  return `otpauth://totp/${label}?${params.toString()}`;
}

/** Human-friendly recovery code, e.g. K7QW-3ZP2-M9RA-X4TD (80 bits). */
export function generateRecoveryCodes(count = 10) {
  const codes = [];
  for (let i = 0; i < count; i += 1) {
    const raw = base32Encode(crypto.randomBytes(10)).match(/.{1,4}/g).join('-');
    codes.push(raw);
  }
  return codes;
}

export function normalizeRecoveryCode(code) {
  return String(code ?? '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

export function hashRecoveryCode(code) {
  return crypto.createHash('sha256').update(`recovery:${normalizeRecoveryCode(code)}`).digest('hex');
}
