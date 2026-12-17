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
export const REFRESH_TTL_MS = 30 * 24 * 3600 * 1000;
/**
 * Two tabs (or a page plus its prefetch) can race with the same refresh token.
 * Within this window a replay answers "retry" instead of assuming theft and
 * revoking the family; after it, reuse still revokes everything.
 */
export const REFRESH_RACE_GRACE_MS = 30_000;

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

export async function createSession(db, userId, { ttlMs = SESSION_TTL_MS, ip = null, userAgent = null } = {}) {
  const token = newSessionToken();
  const now = Date.now();
  const expiresAt = now + ttlMs;
  await db.prepare(
    'insert into user_sessions(token_hash, user_id, created_at, expires_at, last_seen_at, ip, user_agent) values(?,?,?,?,?,?,?)',
  ).run(hashToken(token), userId, now, expiresAt, now, ip, userAgent ? String(userAgent).slice(0, 300) : null);
  return { token, expiresAt };
}

function newRefreshToken() {
  return crypto.randomBytes(48).toString('base64url');
}

/**
 * Create a bearer session plus a rotating refresh token (30 days by default).
 * Refresh tokens are stored hashed and grouped into a rotation family.
 */
export async function createAuthSession(
  db,
  userId,
  { ttlMs = SESSION_TTL_MS, refreshTtlMs = REFRESH_TTL_MS, ip = null, userAgent = null, familyId = null, now = Date.now() } = {},
) {
  const session = await createSession(db, userId, { ttlMs, ip, userAgent });
  const refreshToken = newRefreshToken();
  const family = familyId || crypto.randomBytes(16).toString('hex');
  const refreshExpiresAt = now + refreshTtlMs;
  await db.prepare(
    'insert into refresh_tokens(token_hash, user_id, session_token_hash, family_id, created_at, expires_at) values(?,?,?,?,?,?)',
  ).run(hashToken(refreshToken), userId, hashToken(session.token), family, now, refreshExpiresAt);
  return { ...session, refreshToken, refreshExpiresAt, familyId: family };
}

/**
 * Exchange a single-use refresh token for a fresh session + refresh token.
 * Replaying an already-used token revokes the whole family (session + tokens).
 */
export async function rotateRefreshToken(db, rawToken, { ip = null, userAgent = null, ttlMs = SESSION_TTL_MS, refreshTtlMs = REFRESH_TTL_MS, now = Date.now() } = {}) {
  const raw = String(rawToken ?? '').trim();
  if (!raw || raw.length > 256) return { error: 'invalid refresh token', status: 401 };
  const hash = hashToken(raw);
  const row = await db.prepare('select * from refresh_tokens where token_hash=?').get(hash);
  if (!row) return { error: 'invalid refresh token', status: 401 };
  if (row.used_at != null) {
    // A concurrent request (second tab, prefetch) can replay the token moments
    // after a successful rotation. Ask the caller to retry with the new cookie
    // instead of revoking a legitimate family.
    if (now - Number(row.used_at) <= REFRESH_RACE_GRACE_MS) {
      return { error: 'refresh already in progress; retry with the new token', status: 409, retry: true };
    }
    // Token reuse after the grace window: assume theft and kill the family.
    await db.prepare(
      'delete from user_sessions where token_hash in (select session_token_hash from refresh_tokens where family_id=?)',
    ).run(row.family_id);
    await db.prepare('delete from refresh_tokens where family_id=?').run(row.family_id);
    return { error: 'refresh token reuse detected; all sessions in this family were revoked', status: 401, reused: true };
  }
  if (row.expires_at <= now) {
    await db.prepare('delete from refresh_tokens where token_hash=?').run(hash);
    return { error: 'refresh token expired', status: 401 };
  }
  const user = await db.prepare('select * from users where id=?').get(row.user_id);
  if (!user || user.disabled_at) {
    await db.prepare('delete from refresh_tokens where token_hash=?').run(hash);
    return { error: 'account unavailable', status: 401 };
  }
  const next = await db.transaction(async () => {
    // Rotate the bearer session as well so the old access token stops working.
    await db.prepare('delete from user_sessions where token_hash=?').run(row.session_token_hash);
    const created = await createAuthSession(db, user.id, {
      ttlMs,
      refreshTtlMs,
      ip,
      userAgent,
      familyId: row.family_id,
      now,
    });
    await db.prepare('update refresh_tokens set used_at=?, replaced_by=? where token_hash=? and used_at is null').run(
      now,
      hashToken(created.refreshToken),
      hash,
    );
    return created;
  })();
  return { ok: true, user, ...next };
}

/** Resolve a raw bearer token to an active user, or null. */
export async function getSession(db, token) {
  if (!token) return null;
  const row = await db
    .prepare(
      `select s.token_hash, s.user_id, s.expires_at, s.last_seen_at,
              u.id, u.email, u.name, u.created_at, u.disabled_at, u.totp_enabled_at
       from user_sessions s
       join users u on u.id = s.user_id
       where s.token_hash=?`,
    )
    .get(hashToken(token));
  if (!row) return null;
  const now = Date.now();
  if (row.expires_at <= now || row.disabled_at) {
    await db.prepare('delete from user_sessions where token_hash=?').run(row.token_hash);
    return null;
  }
  // Avoid a write on every authenticated read.
  if (!row.last_seen_at || now - row.last_seen_at > 60_000) {
    await db.prepare('update user_sessions set last_seen_at=? where token_hash=?').run(now, row.token_hash);
  }
  return {
    tokenHash: row.token_hash,
    expiresAt: row.expires_at,
    user: {
      id: row.id,
      email: row.email,
      name: row.name ?? null,
      created_at: row.created_at,
      totp_enabled_at: row.totp_enabled_at ?? null,
    },
  };
}

export async function revokeSession(db, token) {
  const hash = hashToken(token);
  await db.prepare('delete from refresh_tokens where session_token_hash=?').run(hash);
  return (await db.prepare('delete from user_sessions where token_hash=?').run(hash)).changes;
}

export async function revokeUserSessions(db, userId, exceptTokenHash = null) {
  if (exceptTokenHash) {
    await db.prepare('delete from refresh_tokens where user_id=? and session_token_hash<>?').run(userId, exceptTokenHash);
    return (
      await db.prepare('delete from user_sessions where user_id=? and token_hash<>?').run(userId, exceptTokenHash)
    ).changes;
  }
  await db.prepare('delete from refresh_tokens where user_id=?').run(userId);
  return (await db.prepare('delete from user_sessions where user_id=?').run(userId)).changes;
}

export async function pruneSessions(db) {
  return (await db.prepare('delete from user_sessions where expires_at <= ?').run(Date.now())).changes;
}

/** Opaque public id for a session row (never exposes the token hash itself). */
export function sessionPublicId(tokenHash) {
  return crypto.createHash('sha256').update(`session:${tokenHash}`).digest('hex').slice(0, 16);
}

/** Active sessions for a user (device list), newest first. */
export async function listUserSessions(db, userId, currentTokenHash = null, now = Date.now()) {
  const rows = await db
    .prepare(
      `select token_hash, created_at, last_seen_at, expires_at, ip, user_agent
       from user_sessions
       where user_id=? and expires_at > ?
       order by coalesce(last_seen_at, created_at) desc`,
    )
    .all(userId, now);
  return rows.map((row) => ({
    id: sessionPublicId(row.token_hash),
    created_at: row.created_at,
    last_seen_at: row.last_seen_at ?? null,
    expires_at: row.expires_at,
    ip: row.ip ?? null,
    user_agent: row.user_agent ?? null,
    current: Boolean(currentTokenHash && row.token_hash === currentTokenHash),
  }));
}

/** Revoke one of the user's sessions by public id. Returns true if removed. */
export async function revokeUserSessionById(db, userId, publicId) {
  const rows = await db.prepare('select token_hash from user_sessions where user_id=?').all(userId);
  for (const row of rows) {
    if (sessionPublicId(row.token_hash) === String(publicId)) {
      await db.prepare('delete from refresh_tokens where session_token_hash=?').run(row.token_hash);
      return (await db.prepare('delete from user_sessions where token_hash=? and user_id=?').run(row.token_hash, userId)).changes > 0;
    }
  }
  return false;
}

/** Businesses + role for a user, newest first. */
export async function userBusinesses(db, userId) {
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
  return {
    id: row.id,
    email: row.email,
    name: row.name ?? null,
    created_at: row.created_at,
    two_factor_enabled: Boolean(row.totp_enabled_at),
  };
}
