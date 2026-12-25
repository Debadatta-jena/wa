// 2FA (TOTP + recovery codes) and rotating refresh tokens over real HTTP.
process.env.DB_PATH = ':memory:';
process.env.ROLE = 'api';
process.env.PORT = '0';
process.env.LOG_LEVEL = 'silent';
process.env.ADMIN_KEY = 'test-admin-key-mfa-0123456789';
process.env.VERIFY_TOKEN = 'test-verify-token-mfa-0123456789';
process.env.DATA_ENCRYPTION_KEY = 'a'.repeat(64);
process.env.OLLAMA_HOST = 'http://127.0.0.1:1';

const { test, before, after } = await import('node:test');
const assert = (await import('node:assert/strict')).default;
const { server } = await import('../src/server.js');
const db = (await import('../src/db-async.js')).default;
const { totp } = await import('../src/totp.js');
const { pruneMfa } = await import('../src/mfa.js');
const { runMaintenance } = await import('../src/maintenance.js');

if (!server.listening) await new Promise((resolve) => server.once('listening', resolve));

const base = () => `http://127.0.0.1:${server.address().port}`;

async function api(method, path, body, token) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(base() + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, json, text };
}

let session;
let userId;

before(async () => {
  const signup = await api('POST', '/auth/signup', {
    email: 'mfa-owner@example.com',
    password: 'owner-password-1',
    name: 'MFA Owner',
    business_name: 'MFA Studio',
  });
  assert.equal(signup.status, 201, signup.text);
  session = signup.json;
  userId = session.user.id;
});

after(async () => new Promise((resolve) => server.close(resolve)));

test('login issues a refresh token and never exposes password or TOTP secrets', async () => {
  assert.ok(session.refresh_token && session.refresh_token.length >= 40);
  assert.ok(session.refresh_expires_at > session.expires_at);
  const login = await api('POST', '/auth/login', { email: 'mfa-owner@example.com', password: 'owner-password-1' });
  assert.equal(login.status, 200, login.text);
  assert.ok(login.json.refresh_token);
  assert.equal(login.json.user.two_factor_enabled, false);
  assert.equal(login.json.user.password_hash, undefined);
  assert.equal(login.json.user.totp_secret_enc, undefined);

  const me = await api('GET', '/auth/me', undefined, login.json.token);
  assert.equal(me.status, 200);
  assert.equal(me.json.user.two_factor_enabled, false);
  assert.equal(me.json.user.totp_secret_enc, undefined);
  assert.equal(me.json.user.totp_enabled_at, undefined);
});

test('TOTP setup, confirmation and recovery codes', async () => {
  const status = await api('GET', '/auth/2fa/status', undefined, session.token);
  assert.equal(status.status, 200);
  assert.equal(status.json.enabled, false);

  const setup = await api('POST', '/auth/2fa/setup', {}, session.token);
  assert.equal(setup.status, 200, setup.text);
  assert.match(setup.json.secret, /^[A-Z2-7]{32}$/);
  assert.match(setup.json.otpauth_url, /^otpauth:\/\/totp\//);
  assert.match(setup.json.otpauth_url, new RegExp(`secret=${setup.json.secret}`));
  const secret = setup.json.secret;

  // The pending secret is encrypted at rest.
  const row = await db.prepare('select totp_secret_enc, totp_enabled_at from users where id=?').get(userId);
  assert.match(row.totp_secret_enc, /^enc:v1:/);
  assert.equal(row.totp_enabled_at, null);
  assert.notEqual(row.totp_secret_enc, secret);

  const wrong = await api('POST', '/auth/2fa/enable', { code: '000000' }, session.token);
  assert.equal(wrong.status, 400);

  const enable = await api('POST', '/auth/2fa/enable', { code: totp(secret) }, session.token);
  assert.equal(enable.status, 200, enable.text);
  assert.equal(enable.json.recovery_codes.length, 10);
  for (const code of enable.json.recovery_codes) assert.match(code, /^[A-Z2-7]{4}(-[A-Z2-7]{4}){3}$/);

  const after = await api('GET', '/auth/2fa/status', undefined, session.token);
  assert.equal(after.json.enabled, true);
  assert.equal(after.json.recovery_codes_remaining, 10);

  const again = await api('POST', '/auth/2fa/setup', {}, session.token);
  assert.equal(again.status, 409);
});

test('login with 2FA requires the second factor and does not issue a session early', async () => {
  const login = await api('POST', '/auth/login', { email: 'mfa-owner@example.com', password: 'owner-password-1' });
  assert.equal(login.status, 200, login.text);
  assert.equal(login.json.two_factor_required, true);
  assert.ok(login.json.challenge);
  assert.equal(login.json.token, undefined);
  assert.equal(login.json.refresh_token, undefined);
  assert.ok(login.json.expires_at > Date.now());
  // The challenge token is stored hashed, never raw.
  const stored = await db.prepare('select token_hash from mfa_challenges').get();
  assert.notEqual(stored.token_hash, login.json.challenge);

  const bad = await api('POST', '/auth/2fa/verify', { challenge: login.json.challenge, code: '111111' });
  assert.equal(bad.status, 401);

  const badChallenge = await api('POST', '/auth/2fa/verify', { challenge: 'not-a-real-challenge', code: '123456' });
  assert.equal(badChallenge.status, 401);

  // The plaintext recovery codes are only returned once, so issue a fresh set
  // through the authenticated regenerate endpoint below.
  const secret = await db.prepare('select totp_secret_enc from users where id=?').get(userId);
  assert.ok(secret.totp_secret_enc);

  // Simulate the clock advancing past the step consumed during enrollment so a
  // fresh TOTP code is accepted.
  const { decryptSecret } = await import('../src/secrets.js');
  const plainSecret = decryptSecret(secret.totp_secret_enc);
  await db.prepare('update users set totp_last_step=? where id=?').run(Math.floor(Date.now() / 30000) - 2, userId);
  const future = await api('POST', '/auth/2fa/verify', {
    challenge: login.json.challenge,
    code: totp(plainSecret),
  });
  assert.equal(future.status, 200, future.text);
  assert.ok(future.json.token);
  assert.ok(future.json.refresh_token);
  assert.equal(future.json.user.two_factor_enabled, true);

  // The same challenge cannot be replayed.
  const replayChallenge = await api('POST', '/auth/2fa/verify', {
    challenge: login.json.challenge,
    code: totp(plainSecret),
  });
  assert.equal(replayChallenge.status, 401);
});

test('recovery codes are single-use and TOTP codes cannot be replayed', async () => {
  const { decryptSecret } = await import('../src/secrets.js');
  const plainSecret = decryptSecret((await db.prepare('select totp_secret_enc from users where id=?').get(userId)).totp_secret_enc);

  // Regenerate recovery codes using a valid TOTP for the next step.
  await db.prepare('update users set totp_last_step=? where id=?').run(Math.floor(Date.now() / 30000) - 2, userId);
  const regen = await api('POST', '/auth/2fa/recovery-codes', { code: totp(plainSecret) }, session.token);
  assert.equal(regen.status, 200, regen.text);
  const codes = regen.json.recovery_codes;
  assert.equal(codes.length, 10);

  const login1 = await api('POST', '/auth/login', { email: 'mfa-owner@example.com', password: 'owner-password-1' });
  assert.equal(login1.json.two_factor_required, true);
  const viaRecovery = await api('POST', '/auth/2fa/verify', {
    challenge: login1.json.challenge,
    code: codes[0],
  });
  assert.equal(viaRecovery.status, 200, viaRecovery.text);
  assert.ok(viaRecovery.json.token);

  const remaining = await api('GET', '/auth/2fa/status', undefined, viaRecovery.json.token);
  assert.equal(remaining.json.recovery_codes_remaining, 9);

  // Reusing the same recovery code fails.
  const login2 = await api('POST', '/auth/login', { email: 'mfa-owner@example.com', password: 'owner-password-1' });
  const reused = await api('POST', '/auth/2fa/verify', { challenge: login2.json.challenge, code: codes[0] });
  assert.equal(reused.status, 401);

  // TOTP step already consumed by enrollment/login cannot be replayed.
  await db.prepare('update users set totp_last_step=? where id=?').run(Math.floor(Date.now() / 30000) + 1, userId);
  const login3 = await api('POST', '/auth/login', { email: 'mfa-owner@example.com', password: 'owner-password-1' });
  const totpReplay = await api('POST', '/auth/2fa/verify', {
    challenge: login3.json.challenge,
    code: totp(plainSecret),
  });
  assert.equal(totpReplay.status, 401);

  // Wrong codes exhaust a challenge (5 attempts) and destroy it.
  const login4 = await api('POST', '/auth/login', { email: 'mfa-owner@example.com', password: 'owner-password-1' });
  for (let i = 0; i < 4; i += 1) {
    const r = await api('POST', '/auth/2fa/verify', { challenge: login4.json.challenge, code: '999999' });
    assert.equal(r.status, 401);
  }
  const locked = await api('POST', '/auth/2fa/verify', { challenge: login4.json.challenge, code: '999999' });
  assert.equal(locked.status, 429);
  const afterLock = await api('POST', '/auth/2fa/verify', { challenge: login4.json.challenge, code: codes[1] });
  assert.equal(afterLock.status, 401);
});

test('2FA can be disabled only with a valid factor and clears recovery codes', async () => {
  const { decryptSecret } = await import('../src/secrets.js');
  const plainSecret = decryptSecret((await db.prepare('select totp_secret_enc from users where id=?').get(userId)).totp_secret_enc);
  await db.prepare('update users set totp_last_step=? where id=?').run(Math.floor(Date.now() / 30000) - 2, userId);

  const wrong = await api('POST', '/auth/2fa/disable', { code: '000000' }, session.token);
  assert.equal(wrong.status, 400);
  const ok = await api('POST', '/auth/2fa/disable', { code: totp(plainSecret) }, session.token);
  assert.equal(ok.status, 200, ok.text);

  const status = await api('GET', '/auth/2fa/status', undefined, session.token);
  assert.equal(status.json.enabled, false);
  assert.equal(status.json.recovery_codes_remaining, 0);
  assert.equal((await db.prepare('select count(*) as n from user_recovery_codes where user_id=?').get(userId)).n, 0);

  const login = await api('POST', '/auth/login', { email: 'mfa-owner@example.com', password: 'owner-password-1' });
  assert.equal(login.status, 200, login.text);
  assert.ok(login.json.token);
  assert.equal(login.json.two_factor_required, undefined);
});

test('refresh tokens rotate, revoke old bearer tokens and detect reuse', async () => {
  const login = await api('POST', '/auth/login', { email: 'mfa-owner@example.com', password: 'owner-password-1' });
  assert.equal(login.status, 200, login.text);
  const first = login.json;

  const rotated = await api('POST', '/auth/refresh', { refresh_token: first.refresh_token });
  assert.equal(rotated.status, 200, rotated.text);
  assert.ok(rotated.json.token && rotated.json.token !== first.token);
  assert.ok(rotated.json.refresh_token && rotated.json.refresh_token !== first.refresh_token);
  assert.equal(rotated.json.user.id, userId);

  // Old bearer token stops working after rotation; new one works.
  const oldBearer = await api('GET', '/auth/me', undefined, first.token);
  assert.equal(oldBearer.status, 401);
  const newBearer = await api('GET', '/auth/me', undefined, rotated.json.token);
  assert.equal(newBearer.status, 200);

  // A concurrent replay within the grace window is a retry, not theft: two
  // tabs can share one cookie and race the rotation.
  const racing = await api('POST', '/auth/refresh', { refresh_token: first.refresh_token });
  assert.equal(racing.status, 409);

  // Replaying the used refresh token after the grace window kills the family.
  await db.prepare('update refresh_tokens set used_at = used_at - 60000 where used_at is not null').run();
  const replay = await api('POST', '/auth/refresh', { refresh_token: first.refresh_token });
  assert.equal(replay.status, 401);
  assert.match(replay.json.error, /reuse/i);
  const familyBearer = await api('GET', '/auth/me', undefined, rotated.json.token);
  assert.equal(familyBearer.status, 401);
  const familyRefresh = await api('POST', '/auth/refresh', { refresh_token: rotated.json.refresh_token });
  assert.equal(familyRefresh.status, 401);

  // Garbage and missing tokens are rejected without creating sessions.
  assert.equal((await api('POST', '/auth/refresh', { refresh_token: 'nope' })).status, 401);
  assert.equal((await api('POST', '/auth/refresh', {})).status, 401);

  // Logout revokes the refresh token as well.
  const login2 = await api('POST', '/auth/login', { email: 'mfa-owner@example.com', password: 'owner-password-1' });
  const logout = await api('POST', '/auth/logout', {}, login2.json.token);
  assert.equal(logout.status, 200);
  const afterLogout = await api('POST', '/auth/refresh', { refresh_token: login2.json.refresh_token });
  assert.equal(afterLogout.status, 401);
});

test('expired refresh tokens and MFA challenges are pruned', async () => {
  const now = Date.now();
  const expired = now - 1000;
  await db.prepare(
    'insert into refresh_tokens(token_hash, user_id, session_token_hash, family_id, created_at, expires_at) values(?,?,?,?,?,?)',
  ).run('expired-refresh-hash', userId, 'none', 'fam-expired', expired - 1000, expired);
  await db.prepare('insert into mfa_challenges(token_hash, user_id, created_at, expires_at, attempts) values(?,?,?,?,0)').run(
    'expired-challenge-hash',
    userId,
    expired - 1000,
    expired,
  );
  const result = await runMaintenance({ now, env: { ...process.env, RETENTION_WEBHOOK_EVENTS_DAYS: '0', RETENTION_OUTBOX_DAYS: '0', RETENTION_MESSAGES_DAYS: '0', RETENTION_AUDIT_DAYS: '0', RETENTION_CONVERSATION_NOTES_DAYS: '0' }, db });
  assert.equal(result.expired_refresh_tokens, 1);
  assert.equal(result.mfa_challenges, 1);
  assert.equal(await db.prepare("select 1 from refresh_tokens where token_hash='expired-refresh-hash'").get(), undefined);
  assert.equal((await pruneMfa(db, { now })).mfa_challenges, 0);
});
