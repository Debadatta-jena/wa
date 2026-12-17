// Two-factor authentication (TOTP + single-use recovery codes) and short-lived
// login challenges. Secrets are encrypted at rest and recovery codes are stored
// only as SHA-256 hashes (codes carry 80 bits of entropy).
import crypto from 'node:crypto';
import { config } from './config.js';
import { decryptSecret, encryptSecret } from './secrets.js';
import {
  generateRecoveryCodes,
  generateTotpSecret,
  hashRecoveryCode,
  otpauthUrl,
  verifyTotp,
} from './totp.js';

export const MFA_CHALLENGE_TTL_MS = 5 * 60 * 1000;
export const MFA_CHALLENGE_MAX_ATTEMPTS = 5;
export const RECOVERY_CODE_COUNT = 10;

function tokenHash(token) {
  return crypto.createHash('sha256').update(String(token ?? '')).digest('hex');
}

export function mfaEnabled(user) {
  return Boolean(user?.totp_enabled_at && user?.totp_secret_enc);
}

function activeSecret(user) {
  if (!user?.totp_secret_enc) return null;
  return decryptSecret(user.totp_secret_enc);
}

async function storeRecoveryCodes(db, userId, now) {
  const codes = generateRecoveryCodes(RECOVERY_CODE_COUNT);
  const insert = db.prepare(
    'insert into user_recovery_codes(user_id, code_hash, created_at) values(?,?,?)',
  );
  const tx = db.transaction(async () => {
    await db.prepare('delete from user_recovery_codes where user_id=?').run(userId);
    for (const code of codes) await insert.run(userId, hashRecoveryCode(code), now);
  });
  await tx();
  return codes;
}

/** Begin enrollment: generate and store a pending (not yet enabled) secret. */
export async function setupTotp(db, user, { now = Date.now() } = {}) {
  if (mfaEnabled(user)) return { error: 'two-factor authentication is already enabled', status: 409 };
  const secret = generateTotpSecret();
  await db.prepare(
    'update users set totp_secret_enc=?, totp_enabled_at=null, totp_last_step=null where id=?',
  ).run(encryptSecret(secret), user.id);
  return {
    ok: true,
    secret,
    otpauth_url: otpauthUrl({ secret, account: user.email, issuer: config.mfaIssuer }),
    issuer: config.mfaIssuer,
  };
}

/** Confirm enrollment with the first code; returns one-time recovery codes. */
export async function enableTotp(db, user, code, { now = Date.now() } = {}) {
  if (mfaEnabled(user)) return { error: 'two-factor authentication is already enabled', status: 409 };
  if (!user.totp_secret_enc) return { error: 'start two-factor setup first', status: 400 };
  const secret = activeSecret(user);
  if (!secret) return { error: 'stored two-factor secret cannot be decrypted; set it up again', status: 409 };
  const verified = verifyTotp(secret, code, { now });
  if (!verified.ok) return { error: 'invalid authenticator code', status: 400 };
  const recovery = await db.transaction(async () => {
    await db.prepare('update users set totp_enabled_at=?, totp_last_step=? where id=?').run(
      now,
      verified.step,
      user.id,
    );
    return storeRecoveryCodes(db, user.id, now);
  })();
  return { ok: true, recovery_codes: recovery };
}

/**
 * Check a TOTP code or a recovery code for an already-enabled user.
 * TOTP steps are single-use (replay of the same time step is rejected).
 * Recovery codes are consumed exactly once.
 */
export async function consumeSecondFactor(db, user, code, { now = Date.now() } = {}) {
  if (!mfaEnabled(user)) return { ok: false };
  const clean = String(code ?? '').trim();
  if (!clean) return { ok: false };

  // Recovery codes contain letters; TOTP codes are digits only.
  if (!/^\d{6,8}$/.test(clean.replace(/[\s-]/g, ''))) {
    const hash = hashRecoveryCode(clean);
    const row = await db
      .prepare('select id from user_recovery_codes where user_id=? and code_hash=? and used_at is null')
      .get(user.id, hash);
    if (!row) return { ok: false };
    const changed = (
      await db.prepare('update user_recovery_codes set used_at=? where id=? and used_at is null').run(now, row.id)
    ).changes;
    return changed ? { ok: true, method: 'recovery' } : { ok: false };
  }

  const secret = activeSecret(user);
  if (!secret) return { ok: false };
  const verified = verifyTotp(secret, clean, { now });
  if (!verified.ok) return { ok: false };
  const previous = user.totp_last_step ?? -1;
  if (verified.step <= previous) return { ok: false };
  const changed = (
    await db
      .prepare('update users set totp_last_step=? where id=? and (totp_last_step is null or totp_last_step < ?)')
      .run(verified.step, user.id, verified.step)
  ).changes;
  if (!changed) return { ok: false };
  return { ok: true, method: 'totp' };
}

export async function disableTotp(db, userId, { now = Date.now() } = {}) {
  await db.prepare('update users set totp_secret_enc=null, totp_enabled_at=null, totp_last_step=null where id=?').run(userId);
  await db.prepare('delete from user_recovery_codes where user_id=?').run(userId);
  return { ok: true, disabled_at: now };
}

/** Regenerate recovery codes after verifying a current second factor. */
export async function regenerateRecoveryCodes(db, userId, { now = Date.now() } = {}) {
  return storeRecoveryCodes(db, userId, now);
}

async function verifyCodeForUser(db, user, code, { now } = {}) {
  // Used by disable/regenerate: accepts TOTP or a recovery code like login.
  return consumeSecondFactor(db, await db.prepare('select * from users where id=?').get(user.id), code, { now });
}

export async function disableWithSecondFactor(db, user, code, { now = Date.now() } = {}) {
  const verified = await verifyCodeForUser(db, user, code, { now });
  if (!verified.ok) return { error: 'invalid authenticator or recovery code', status: 400 };
  await disableTotp(db, user.id, { now });
  return { ok: true, method: verified.method };
}

export async function regenerateWithSecondFactor(db, user, code, { now = Date.now() } = {}) {
  const verified = await verifyCodeForUser(db, user, code, { now });
  if (!verified.ok) return { error: 'invalid authenticator or recovery code', status: 400 };
  return { ok: true, recovery_codes: await regenerateRecoveryCodes(db, user.id, { now }) };
}

/** Short-lived MFA login challenge created after a correct password. */
export async function createMfaChallenge(db, userId, { now = Date.now() } = {}) {
  const challenge = crypto.randomBytes(32).toString('base64url');
  await db.prepare('delete from mfa_challenges where expires_at <= ?').run(now);
  await db.prepare(
    'insert into mfa_challenges(token_hash, user_id, created_at, expires_at, attempts) values(?,?,?,?,0)',
  ).run(tokenHash(challenge), userId, now, now + MFA_CHALLENGE_TTL_MS);
  return { challenge, expires_at: now + MFA_CHALLENGE_TTL_MS };
}

/**
 * Resolve a login challenge with a second factor. Returns { ok, user } or
 * { error, status }. Challenges are single-use, expire in 5 minutes and lock
 * after 5 wrong codes.
 */
export async function verifyMfaChallenge(db, challenge, code, { now = Date.now() } = {}) {
  if (!challenge) return { error: 'challenge and code are required', status: 400 };
  const hash = tokenHash(challenge);
  const row = await db.prepare('select * from mfa_challenges where token_hash=?').get(hash);
  if (!row) return { error: 'login challenge is invalid or has expired', status: 401 };
  if (row.expires_at <= now) {
    await db.prepare('delete from mfa_challenges where token_hash=?').run(hash);
    return { error: 'login challenge is invalid or has expired', status: 401 };
  }
  if (row.attempts >= MFA_CHALLENGE_MAX_ATTEMPTS) {
    await db.prepare('delete from mfa_challenges where token_hash=?').run(hash);
    return { error: 'too many incorrect codes; sign in again', status: 429 };
  }
  const user = await db.prepare('select * from users where id=?').get(row.user_id);
  if (!user || user.disabled_at || !mfaEnabled(user)) {
    await db.prepare('delete from mfa_challenges where token_hash=?').run(hash);
    return { error: 'login challenge is invalid or has expired', status: 401 };
  }
  const verified = await consumeSecondFactor(db, user, code, { now });
  if (!verified.ok) {
    const attempts = row.attempts + 1;
    if (attempts >= MFA_CHALLENGE_MAX_ATTEMPTS) {
      await db.prepare('delete from mfa_challenges where token_hash=?').run(hash);
      return { error: 'too many incorrect codes; sign in again', status: 429 };
    }
    await db.prepare('update mfa_challenges set attempts=? where token_hash=?').run(attempts, hash);
    return { error: 'invalid authenticator or recovery code', status: 401 };
  }
  await db.prepare('delete from mfa_challenges where token_hash=?').run(hash);
  return { ok: true, user, method: verified.method };
}

export async function pruneMfa(db, { now = Date.now() } = {}) {
  const challenges = (await db.prepare('delete from mfa_challenges where expires_at <= ?').run(now)).changes;
  const codes = (
    await db.prepare('delete from user_recovery_codes where user_id not in (select id from users)').run()
  ).changes;
  return { mfa_challenges: challenges, orphan_recovery_codes: codes };
}
