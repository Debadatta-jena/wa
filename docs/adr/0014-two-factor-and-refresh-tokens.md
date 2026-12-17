# ADR 0014 - Two-factor authentication and rotating refresh tokens

## Status
Accepted.

## Context
ADR 0013 added production hardening (encrypted tenant credentials, session listing,
CSP, retention, metrics) and listed two auth gaps as follow-ups: there was no second
factor for password sign-in and sessions were fixed 7-day bearer tokens with no
refresh/rotation mechanism. Both are expected of a production multi-tenant SaaS.

## Decision

### TOTP two-factor authentication
- `src/totp.js` implements RFC 6238 TOTP (HMAC-SHA1, 6 digits, 30-second steps,
  +/-1 step drift) and RFC 4648 base32 with zero external dependencies; verification
  uses timing-safe comparison.
- `src/mfa.js` manages enrollment and login challenges:
  - `users.totp_secret_enc` (AES-256-GCM via `DATA_ENCRYPTION_KEY`),
    `users.totp_enabled_at`, `users.totp_last_step`.
  - `user_recovery_codes` stores only SHA-256 hashes of 10 recovery codes (80 bits
    each, base32 grouped); each code is consumed once.
  - `mfa_challenges` stores hashed, single-use challenge tokens created after a correct
    password for a 2FA-enabled account; TTL 5 minutes, locked after 5 wrong codes.
  - TOTP time steps are single-use (`totp_last_step`), so a captured code cannot be
    replayed inside its window. Enabling 2FA does not trust a code already consumed by
    enrollment.
- Endpoints:
  - `POST /auth/login` returns `{ two_factor_required: true, challenge, expires_at }`
    instead of a session when 2FA is enabled.
  - `POST /auth/2fa/verify` `{ challenge, code }` -> normal session + refresh payload.
  - `GET /auth/2fa/status` -> `{ enabled, recovery_codes_remaining }`.
  - `POST /auth/2fa/setup` -> pending encrypted secret + `otpauth://` URL (`MFA_ISSUER`).
  - `POST /auth/2fa/enable` `{ code }` -> enables + returns recovery codes once.
  - `POST /auth/2fa/disable` `{ code }` and `POST /auth/2fa/recovery-codes` `{ code }`
    require a current TOTP or recovery code and are rate-limited per user.
  - Enabling/disabling 2FA revokes all other sessions and their refresh tokens.
- Dashboard: login forms (tenant and `/ops`) have a second step for the code;
  Settings has a two-factor card for setup, confirmation, recovery codes, regeneration
  and disabling.
- Operator recovery: `npm run reset-2fa -- --email <email>` (shell/DB access only)
  disables TOTP, clears challenges/recovery codes and revokes all sessions.

### Rotating refresh tokens
- `refresh_tokens` stores only SHA-256 hashes with `user_id`, `session_token_hash`,
  `family_id`, timestamps and rotation metadata. TTL is 30 days.
- All session-issuing paths (signup, login, 2FA verification, invitation acceptance)
  return `refresh_token` + `refresh_expires_at` along with the 7-day bearer token.
- `POST /auth/refresh` `{ refresh_token }`:
  - atomically deletes the old bearer session, issues a new session + refresh token in
    the same family, and marks the presented token used;
  - presenting an already-used token revokes every session and refresh token in that
    family (theft/reuse detection) and increments metrics/audit;
  - expired, unknown or disabled-account tokens are rejected with 401.
- Revoking a session (logout, session revoke, revoke-others, password change, 2FA
  toggles, operator reset) also deletes its refresh tokens. Maintenance prunes expired
  refresh tokens and MFA challenges/codes.
- The dashboard stores the bearer in the `sid` cookie and the refresh token in a
  separate httpOnly `rid` cookie (the `/ops` console uses `ops_sid`/`ops_rid` scoped to
  `/ops`). When the bearer expires, middleware redirects through `/session/refresh`
  (`/ops/session/refresh`), a route handler that rotates once with `POST /auth/refresh`
  and sets both cookies again. Device management stays available on the bearer.
- Rotation races (two tabs sharing one cookie) are handled explicitly: a replay within
  30 seconds answers `409` instead of revoking the family, and the dashboard retries once
  before falling back to the login page. Replays after the window still revoke the
  family.

## Consequences
- Users can protect accounts with standard authenticator apps without any new
  dependency. Losing `DATA_ENCRYPTION_KEY` also invalidates TOTP secrets; operator
  reset and re-enrollment is documented in the runbook.
- Existing databases migrate additively via `create table if not exists` and
  `addColumn` in `src/db.js`.
- Refresh token reuse detection is intentionally strict (whole family revoked after the
  30-second race window); clients must persist the newest refresh token from each
  response.
- Tests cover TOTP/recovery flows, challenge lockout, refresh rotation/reuse, pruning
  and migrate cleanly alongside existing auth tests.
