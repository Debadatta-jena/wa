// Password hashing and opaque session tokens for dashboard users.
// Uses Node's built-in scrypt (no new dependencies).
import crypto from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(crypto.scrypt);

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const KEY_LENGTH = 64;
const MAXMEM = 64 * 1024 * 1024;

export const MIN_PASSWORD_LENGTH = 8;
export const MAX_PASSWORD_LENGTH = 200;
export const SESSION_TTL_MS = 7 * 24 * 3600 * 1000;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normalizeEmail(raw) {
  return String(raw ?? '').trim().toLowerCase();
}

export function isValidEmail(email) {
  return typeof email === 'string' && email.length <= 254 && EMAIL_RE.test(email);
}

export function passwordProblem(password) {
  if (typeof password !== 'string') return 'password is required';
  if (password.length < MIN_PASSWORD_LENGTH) return `password must be at least ${MIN_PASSWORD_LENGTH} characters`;
  if (password.length > MAX_PASSWORD_LENGTH) return `password must be at most ${MAX_PASSWORD_LENGTH} characters`;
  if (!password.trim()) return 'password must not be only whitespace';
  return null;
}

export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const derived = await scrypt(password, salt, KEY_LENGTH, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    maxmem: MAXMEM,
  });
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString('base64url')}$${derived.toString('base64url')}`;
}

export async function verifyPassword(password, stored) {
  if (typeof password !== 'string' || typeof stored !== 'string') return false;
  try {
    const [scheme, nRaw, rRaw, pRaw, saltRaw, hashRaw, ...rest] = stored.split('$');
    if (scheme !== 'scrypt' || rest.length) return false;
    const N = Number(nRaw);
    const r = Number(rRaw);
    const p = Number(pRaw);
    if (!Number.isInteger(N) || !Number.isInteger(r) || !Number.isInteger(p)) return false;
    const salt = Buffer.from(saltRaw, 'base64url');
    const expected = Buffer.from(hashRaw, 'base64url');
    if (!salt.length || !expected.length) return false;
    const derived = await scrypt(password, salt, expected.length, { N, r, p, maxmem: MAXMEM });
    return derived.length === expected.length && crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

/** Hash used when the email is unknown so login timing does not leak accounts. */
let dummyHashPromise = null;
export function dummyPasswordHash() {
  if (!dummyHashPromise) dummyHashPromise = hashPassword('not-a-real-password-timing-pad');
  return dummyHashPromise;
}

export function newSessionToken() {
  return crypto.randomBytes(32).toString('base64url');
}

export function hashToken(token) {
  return crypto.createHash('sha256').update(String(token ?? '')).digest('hex');
}

export function parseBearer(req) {
  const header = req.get?.('authorization') || '';
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (match) return match[1].trim();
  const alt = req.get?.('x-user-token');
  return alt && alt.trim() ? alt.trim() : null;
}

export function createSession(db, userId, { ttlMs = SESSION_TTL_MS, ip = null, userAgent = null } = {}) {
  const token = newSessionToken();
  const now = Date.now();
  const expiresAt = now + ttlMs;
  db.prepare(
    'insert into user_sessions(token_hash, user_id, created_at, expires_at, last_seen_at, ip, user_agent) values(?,?,?,?,?,?,?)',
  ).run(hashToken(token), userId, now, expiresAt, now, ip, userAgent ? String(userAgent).slice(0, 300) : null);
  return { token, expiresAt };
}

/** Resolve a raw bearer token to an active user, or null. */
export function getSession(db, token) {
  if (!token) return null;
  const row = db
    .prepare(
      `select s.token_hash, s.user_id, s.expires_at, s.last_seen_at,
              u.id, u.email, u.name, u.created_at, u.disabled_at
       from user_sessions s
       join users u on u.id = s.user_id
       where s.token_hash=?`,
    )
    .get(hashToken(token));
  if (!row) return null;
  const now = Date.now();
  if (row.expires_at <= now || row.disabled_at) {
    db.prepare('delete from user_sessions where token_hash=?').run(row.token_hash);
    return null;
  }
  // Avoid a write on every authenticated read.
  if (!row.last_seen_at || now - row.last_seen_at > 60_000) {
    db.prepare('update user_sessions set last_seen_at=? where token_hash=?').run(now, row.token_hash);
  }
  return {
    tokenHash: row.token_hash,
    expiresAt: row.expires_at,
    user: {
      id: row.id,
      email: row.email,
      name: row.name ?? null,
      created_at: row.created_at,
    },
  };
}

export function revokeSession(db, token) {
  return db.prepare('delete from user_sessions where token_hash=?').run(hashToken(token)).changes;
}

export function revokeUserSessions(db, userId, exceptTokenHash = null) {
  if (exceptTokenHash) {
    return db
      .prepare('delete from user_sessions where user_id=? and token_hash<>?')
      .run(userId, exceptTokenHash).changes;
  }
  return db.prepare('delete from user_sessions where user_id=?').run(userId).changes;
}

export function pruneSessions(db) {
  return db.prepare('delete from user_sessions where expires_at <= ?').run(Date.now()).changes;
}

/** Businesses + role for a user, newest first. */
export function userBusinesses(db, userId) {
  return db
    .prepare(
      `select b.*, m.role
       from memberships m
       join businesses b on b.id = m.business_id
       where m.user_id=?
       order by b.id`,
    )
    .all(userId);
}

export function publicUser(row) {
  return { id: row.id, email: row.email, name: row.name ?? null, created_at: row.created_at };
}
