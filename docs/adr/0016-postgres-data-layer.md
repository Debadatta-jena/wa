# ADR 0016 - PostgreSQL data layer and the production cutover

## Status
Accepted.

## Context
ADR 0001 deferred the SQLite-to-Postgres move to measured triggers (more than one API
replica or sustained >30 booking writes/s). The single-VPS product is now a
commercialization target: it must run in production with verifiable backups, a
restore drill, an offline backup path, legal pages, data export/account closure, and
CI that exercises both backends. The codebase was already ported in slices: every
module imports the async data layer (`src/db-async.js`) instead of `./db.js` or
individual query helpers. What was missing was the production PostgreSQL
implementation of that layer, the cutover of the storage configuration, the
production guard, deployment/CI changes and the documentation.

Options
1. Keep SQLite as the only production backend and keep the async layer as a
   SQLite wrapper; use the new PG backend only for the data layer.
2. Make PostgreSQL the production backend (selected by `DATABASE_URL`) while
   keeping SQLite for local development and the default test run, behind the
   same `db-async.js` interface.
3. A dual-write two-database sync (SQLite + PostgreSQL kept in step by the
   worker/API, with a reconciliation job) - rejected: two sources of truth and
   complexity for no scale trigger.

## Decision
Option 2.

- `src/db-async.js` selects the backend: `DATABASE_URL` set -> PostgreSQL
  (`src/db-pg.js`, pool from `src/pg.js`); unset -> SQLite via a synchronous
  wrapper over `src/db.js`. The wrapper preserves the old best-effite semantics
  (statements run eagerly) so code ported to the async layer keeps working on
  both backends. SQLite stays the zero-config default for dev and tests.
- `src/db-pg.js` implements the same query shape as `src/db.js`:
  - `?` placeholders are rewritten to `$1..$n` (quoted strings and comments
    skipped).
  - transactions are routed through `AsyncLocalStorage`, so nested
    transaction calls share one connection; a nested transaction becomes a
    savepoint.
  - `insert ... returning id` is used where callers need
    `lastInsertRowid`; unique violation detection accepts both
    `SQLITE_CONSTRAINT_UNIQUE` (SQLite) and SQLSTATE `23505` (PostgreSQL).
  - SQL that relied on SQLite typing had to be made PostgreSQL-safe explicitly
  (for example `cast(? as bigint) is null` in `src/schedule.js` instead of
  `? is null`, and `is not distinct from` for `IS ?` comparisons).
- `src/pg.js` registers type parsers: `int8` (OID 20) and `numeric` (OID 1700)
  are returned as JavaScript numbers, matching the SQLite result shapes the
  ported code expects (ids, epoch milliseconds/micros and count/cent/microsum
  aggregates are all far below 2^53).
- `db/postgres/schema.sql` is the production schema (identity `bigint`
  ids, no SQLite pragmas). `scripts/postgres-init.js` (`npm run db:postgres`)
  applies the schema and copies rows from the local SQLite database table by
  table, in one transaction, then runs the legacy repairs
  (`src/legacy-migrations.js`: encrypt legacy plaintext secrets, carry the old
  booking reminder flag, backfill public slugs/timestamps).
- Tests: `tests/test-setup.js`, loaded via `--import`, creates a throwaway
  schema (`wa_test_<pid>_<ts>_<rand>`) per test file, sets
  `DATABASE_URL` with `options=-c search_path=<schema>`, applies
  `db/postgres/schema.sql` and drops the schema afterwards. Run with
  `TEST_DATABASE_URL=... npm run test:postgres` (which also enforces
  `--test-concurrency=1` because concurrent PG pools on the local test
  server produced transient buffer errors). Without
  `TEST_DATABASE_URL`, `npm test` runs the SQLite suite.
- `src/config.js` (`checkEnv`) makes production fail closed: `NODE_ENV=
  production` requires a valid `DATABASE_URL` (`postgres://` or
  `postgresql://`). SQLite remains available for local dev an tests only.
- Verified PostgreSQL backups: `src/backup.js` runs `pg_dump --format=custom`,
  checks the archive with `pg_restore --list` (core tables must be present),
  then restores into a throwaway database and row-counts the core tables.
  Set `PG_BIN` / `PG_DUMP` / `PG_RESTORE` for client tools at least as new as
  the server, `BACKUP_VERIFY_DATABASE_URL` / `BACKUP_VERIFY_MAINTENANCE_URL`
  to restore elsewhere, and `BACKUP_RESTORE_DRILL=0` to skip the drill.
- `docker-compose.yml` starts a bundled `postgres:18` service (password via
  `POSTGRES_PASSWORD`, URL-safe because it is embedded in the app's
  `DATABASE_URL`), applies the schema on first boot, and the app depends on
  it being healthy.
- CI runs the full suite on SQLite and on PostgreSQL (service container + PGDG
  client install for the backup drill), plus the SQLite and PostgreSQL backup
  drills.
- Account closure and data export (owner JSON export, business delete) include
  every business-scoped table, and deleting a business now also removes the
  login, sessions, refresh tokens, recovery codes, MFA challenges and
  password resets of users whose last membership was this business.
- Public legal pages `/terms`, `/privacy`, `/refund` (dashboard), linked from
  signup/login/pricing, with operator identity from `LEGAL_*` variables.

## Consequences
- Code written during the port is backend-agnostic through the `db-async.js`
  interface; no module imports `./db.js` except `src/db-async.js`, and no
  module imports the PG layer directly. `src/db-pg.js` remains the only PG
  adapter.
- Any SQL written for SQLite must be checked for PG compatibility
  (parameter typing, `IS`/`IS NULL` handling, insert return values,
  placeholder limits, `now()`/string casting). Known safe patterns are
  documented in `src/db-pg.js` and in the tests.
- PG-specific SQL (throwaway schema, `search_path` override via
  `options=-c search_path=<schema>`) is test-only; production uses the
  default schema.
- SQLite remains in the image dependencies (it is still used for dev and the
  default tests and by `npm run db:postgres`, which reads a local SQLite
  file); only `DATABASE_URL` selects production storage.
- The ADR 0001 trigger is now satisfied by the availability model
  (single PostgreSQL instance is enough for the product now; scale triggers
  move to read replicas and horizontal replicas).
- The single-VPS deployment now includes the PostgreSQL service, so the
  "zero extra infrastructure" benefit is reduced; `src/backup.js` replaces
  `VACUUM INTO` as the SQLite path still exists for dev/test.
- SQLite-specific tests (schema pragmas, `:memory:` databases) keep running
  on SQLite; the PG-only assertions live in dedicated test files.
- The legal page templates are placeholders that must be reviewed with the
  operator's counsel for the target jurisdiction.
