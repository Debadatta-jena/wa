// SQLite backend (better-sqlite3, synchronous), used for local development and
// the default test run when DATABASE_URL is unset. Production uses PostgreSQL
// (db/postgres/schema.sql + src/db-pg.js), selected by src/db-async.js, which
// is the only module allowed to import this file.
import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { encryptSecret, isEncrypted } from './secrets.js';

const file = process.env.DB_PATH || 'data.db';
if (file !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });

const db = new Database(file);
db.pragma('journal_mode = WAL');
// Durability: in production every acknowledged commit must survive a power loss.
// WAL + NORMAL can lose the last transactions; FULL fsyncs each commit. Tests and
// local development keep NORMAL for speed. Override only with a valid value.
const synchronous = (
  process.env.SQLITE_SYNCHRONOUS || (process.env.NODE_ENV === 'production' ? 'FULL' : 'NORMAL')
).toUpperCase();
if (!['OFF', 'NORMAL', 'FULL', 'EXTRA'].includes(synchronous)) {
  throw new Error(`SQLITE_SYNCHRONOUS must be OFF, NORMAL, FULL or EXTRA (got "${synchronous}")`);
}
db.pragma(`synchronous = ${synchronous}`);
db.pragma('busy_timeout = 5000');
db.pragma('foreign_keys = ON');

db.exec(`
create table if not exists businesses(
  id integer primary key, name text, phone_number_id text unique, wa_token text,
  info text, services text, open_hour int default 9, close_hour int default 18,
  slot_minutes int default 30, days text default '1,2,3,4,5,6', model text,
  currency text default 'USD');
create table if not exists bookings(
  id integer primary key, business_id int, customer text, service text,
  start_ts int, end_ts int, status text default 'confirmed', reminded int default 0);
create table if not exists sessions(
  business_id int, customer text, state text, updated int, primary key(business_id, customer));
create table if not exists messages(
  id integer primary key, business_id int, customer text, role text, body text, ts int);
-- durable webhook dedupe: survives restarts, unlike the old in-memory Set
create table if not exists webhook_events(
  id text primary key, ts integer not null);
-- every outbound message is a row: crash-safe, retried, observable
create table if not exists outbox(
  id integer primary key,
  business_id int not null,
  to_phone text not null,
  kind text not null,
  payload text not null,
  meta text,
  status text default 'pending',
  attempts integer default 0,
  next_attempt_at integer not null,
  last_error text,
  created_at integer not null,
  sent_at integer);
create table if not exists contacts(
  id integer primary key,
  business_id integer not null,
  phone text not null,
  name text,
  opted_out integer default 0,
  last_inbound_at integer,
  created_at integer,
  unique(business_id, phone));
-- scheduling: bookable resources (staff / chairs / rooms)
create table if not exists resources(
  id integer primary key,
  business_id integer not null,
  name text not null,
  active integer default 1,
  created_at integer);
-- per-weekday opening windows in minutes from midnight; resource_id null = business-wide
create table if not exists hours(
  id integer primary key,
  business_id integer not null,
  resource_id integer,
  weekday integer not null,
  opens integer not null,
  closes integer not null);
create table if not exists holidays(
  id integer primary key,
  business_id integer not null,
  resource_id integer,
  date text not null,
  reason text);
create table if not exists waitlist(
  id integer primary key,
  business_id integer not null,
  customer text not null,
  service text,
  status text default 'waiting',
  created_at integer,
  notified_at integer);
-- template campaigns: one row per send, fanned out through the outbox
create table if not exists broadcasts(
  id integer primary key,
  business_id integer not null,
  name text,
  template_name text not null,
  template_lang text not null default 'en_US',
  params text,
  audience text,
  status text not null default 'queued',
  total integer not null default 0,
  created_at integer not null,
  started_at integer,
  finished_at integer);
create table if not exists broadcast_recipients(
  id integer primary key,
  broadcast_id integer not null,
  business_id integer not null,
  phone text not null,
  outbox_id integer,
  status text not null default 'pending',
  error text,
  created_at integer not null,
  unique(broadcast_id, phone));
-- lightweight CRM segmentation: tags are business-scoped and normalised
create table if not exists contact_tags(
  id integer primary key,
  business_id integer not null,
  phone text not null,
  tag text not null,
  created_at integer,
  unique(business_id, phone, tag));
-- SaaS accounts: users sign in with email + password, memberships grant access
-- to one or more businesses with a role. API sessions are opaque random tokens
-- stored only as SHA-256 hashes.
create table if not exists users(
  id integer primary key,
  email text not null unique collate nocase,
  password_hash text not null,
  name text,
  created_at integer not null,
  disabled_at integer,
  totp_secret_enc text,
  totp_enabled_at integer,
  totp_last_step integer);
-- single-use hashed TOTP recovery codes
create table if not exists user_recovery_codes(
  id integer primary key,
  user_id integer not null,
  code_hash text not null,
  created_at integer not null,
  used_at integer);
create index if not exists idx_recovery_codes_user on user_recovery_codes(user_id, used_at);
-- short-lived second-factor login challenges (hashed token, attempt-limited)
create table if not exists mfa_challenges(
  token_hash text primary key,
  user_id integer not null,
  created_at integer not null,
  expires_at integer not null,
  attempts integer not null default 0);
create index if not exists idx_mfa_challenges_user on mfa_challenges(user_id);
create index if not exists idx_mfa_challenges_expires on mfa_challenges(expires_at);
create table if not exists user_sessions(
  token_hash text primary key,
  user_id integer not null,
  created_at integer not null,
  expires_at integer not null,
  last_seen_at integer,
  ip text,
  user_agent text);
-- Rotating refresh tokens: only hashes are stored; single use with reuse detection.
create table if not exists refresh_tokens(
  token_hash text primary key,
  user_id integer not null,
  session_token_hash text not null,
  family_id text not null,
  created_at integer not null,
  expires_at integer not null,
  used_at integer,
  replaced_by text);
create index if not exists idx_refresh_tokens_user on refresh_tokens(user_id);
create index if not exists idx_refresh_tokens_family on refresh_tokens(family_id);
create index if not exists idx_refresh_tokens_session on refresh_tokens(session_token_hash);
-- One row per lifecycle email sent to a business (trial reminders), so the
-- hourly worker never sends the same message twice.
create table if not exists lifecycle_emails(
  business_id integer not null,
  kind text not null,
  sent_at integer not null,
  primary key(business_id, kind));
create table if not exists memberships(
  user_id integer not null,
  business_id integer not null,
  role text not null default 'staff',
  created_at integer not null,
  primary key(user_id, business_id));
create table if not exists invitations(
  id integer primary key,
  business_id integer not null,
  email text not null,
  role text not null default 'staff',
  token_hash text not null unique,
  invited_by integer,
  created_at integer not null,
  expires_at integer not null);
create table if not exists password_resets(
  token_hash text primary key,
  user_id integer not null,
  created_at integer not null,
  expires_at integer not null);
create table if not exists audit_log(
  id integer primary key,
  business_id integer,
  actor_type text not null,
  actor_id integer,
  action text not null,
  entity text,
  entity_id text,
  detail text,
  ip text,
  ts integer not null);
-- team inbox: per-conversation ownership/status, internal notes and reusable replies
create table if not exists conversation_state(
  business_id integer not null,
  customer text not null,
  assigned_user_id integer,
  status text not null default 'open',
  created_at integer not null,
  updated_at integer not null,
  primary key(business_id, customer));
create table if not exists conversation_notes(
  id integer primary key,
  business_id integer not null,
  customer text not null,
  user_id integer,
  body text not null,
  created_at integer not null);
create table if not exists canned_responses(
  id integer primary key,
  business_id integer not null,
  title text not null,
  body text not null,
  created_at integer not null);
-- template studio: local drafts and Meta approval status per business
create table if not exists message_templates(
  id integer primary key,
  business_id integer not null,
  name text not null,
  language text not null default 'en_US',
  category text not null default 'MARKETING',
  header_text text,
  body_text text not null,
  footer_text text,
  buttons text,
  examples text,
  param_count integer not null default 0,
  status text not null default 'draft',
  meta_template_id text,
  rejected_reason text,
  submitted_at integer,
  created_by integer,
  created_at integer not null,
  updated_at integer not null,
  unique(business_id, name, language));
-- Meta cost tracking: one row per successfully sent message (rates from env)
create table if not exists message_costs(
  id integer primary key,
  business_id integer not null,
  outbox_id integer,
  category text not null,
  phone text,
  rate_micros integer not null,
  cost_micros integer not null,
  created_at integer not null);
-- Billing history: one row per handled Stripe event (idempotent by event id),
-- so the platform console can show invoices/payments without calling Stripe.
create table if not exists billing_events(
  id integer primary key,
  business_id integer,
  stripe_event_id text unique,
  type text not null,
  object_id text,
  amount_cents integer,
  currency text,
  status text,
  created_at integer not null);
-- RAG knowledge base: curated Q&A answered without an LLM, with confidence
-- threshold and human handoff when nothing matches.
create table if not exists knowledge_entries(
  id integer primary key,
  business_id integer not null,
  question text not null,
  answer text not null,
  keywords text,
  created_at integer not null,
  updated_at integer not null);
-- No-code keyword flows: deterministic auto-replies with optional buttons.
create table if not exists bot_flows(
  id integer primary key,
  business_id integer not null,
  name text not null,
  keywords text not null,
  steps text not null,
  active integer not null default 1,
  created_at integer not null,
  updated_at integer not null);
`);

// --- schema migrations (additive, safe to run on an existing data.db) ---
const columns = (table) => db.prepare(`pragma table_info(${table})`).all().map((c) => c.name);
const addColumn = (table, name, ddl) => {
  if (!columns(table).includes(name)) db.exec(`alter table ${table} add column ${name} ${ddl}`);
};
addColumn('bookings', 'reminded_at', 'integer');
addColumn('bookings', 'remind_attempts', 'integer default 0');
addColumn('bookings', 'reminder_queued_at', 'integer');
addColumn('businesses', 'wa_waba_id', 'text');
addColumn('businesses', 'reminder_template_name', 'text');
addColumn('businesses', 'reminder_template_lang', "text default 'en_US'");
addColumn('messages', 'wamid', 'text');
addColumn('messages', 'status', 'text');
addColumn('messages', 'error_code', 'integer');
addColumn('messages', 'author', 'text');
addColumn('contacts', 'automation_paused_until', 'integer');
addColumn('businesses', 'timezone', 'text');
addColumn('bookings', 'resource_id', 'integer');
addColumn('bookings', 'buffer_minutes', 'integer default 0');
addColumn('bookings', 'price_cents', 'integer');
addColumn('bookings', 'reference', 'text');
addColumn('bookings', 'source', "text default 'whatsapp'");
addColumn('broadcasts', 'audience', 'text');
addColumn('businesses', 'currency', "text default 'USD'");
addColumn('businesses', 'slug', 'text');
addColumn('businesses', 'created_at', 'integer');
addColumn('businesses', 'plan', "text default 'free'");
addColumn('businesses', 'subscription_status', 'text');
addColumn('businesses', 'stripe_customer_id', 'text');
addColumn('businesses', 'stripe_subscription_id', 'text');
addColumn('businesses', 'trial_ends_at', 'integer');
addColumn('businesses', 'past_due_since', 'integer');
addColumn('contacts', 'attributes', 'text');
addColumn('broadcast_recipients', 'vars', 'text');
addColumn('broadcasts', 'scheduled_at', 'integer');
addColumn('message_templates', 'param_count', 'integer not null default 0');
// Per-tenant Meta credentials: encrypted app secret and per-tenant webhook
// verify token (encrypted with the same key as wa_token). wa_token itself is
// encrypted in place in the existing column.
addColumn('businesses', 'app_secret_enc', 'text');
addColumn('businesses', 'webhook_verify_token', 'text');
// Two-factor authentication (TOTP secret encrypted with DATA_ENCRYPTION_KEY).
addColumn('users', 'totp_secret_enc', 'text');
addColumn('users', 'totp_enabled_at', 'integer');
addColumn('users', 'totp_last_step', 'integer');

// Encrypt any legacy plaintext tenant secrets left over from older versions.
// Runs in a transaction so a concurrent worker never sees a half-migrated row.
{
  try {
    const rows = db
      .prepare(
        `select id, wa_token, app_secret_enc, webhook_verify_token from businesses
         where (wa_token is not null and wa_token <> '' and wa_token not like 'enc:v1:%')
            or (app_secret_enc is not null and app_secret_enc <> '' and app_secret_enc not like 'enc:v1:%')
            or (webhook_verify_token is not null and webhook_verify_token <> '' and webhook_verify_token not like 'enc:v1:%')`,
      )
      .all();
    if (rows.length) {
      const update = db.prepare(
        'update businesses set wa_token=?, app_secret_enc=?, webhook_verify_token=? where id=?',
      );
      const tx = db.transaction(() => {
        for (const row of rows) {
          const waToken = row.wa_token && !isEncrypted(row.wa_token) ? encryptSecret(row.wa_token) : row.wa_token;
          const appSecret = row.app_secret_enc && !isEncrypted(row.app_secret_enc) ? encryptSecret(row.app_secret_enc) : row.app_secret_enc;
          const verifyToken = row.webhook_verify_token && !isEncrypted(row.webhook_verify_token)
            ? encryptSecret(row.webhook_verify_token)
            : row.webhook_verify_token;
          update.run(waToken, appSecret, verifyToken, row.id);
        }
      });
      tx();
    }
  } catch (err) {
    // Config validation will refuse to start production with a bad key; local
    // dev falls back to plaintext so the app is still usable before setup.
    console.warn(`[secrets] could not encrypt existing tenant secrets: ${err.message}`);
  }
}

// carry over the old boolean flag so we never re-send reminders that already went out
db.exec('update bookings set reminded_at = start_ts where reminded = 1 and reminded_at is null');

// Backfill public slugs + timestamps for businesses created before multi-tenancy.
{
  const base = (raw) =>
    String(raw ?? '')
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48)
      .replace(/-+$/g, '') || 'business';
  const taken = db.prepare('select 1 from businesses where slug=? and id<>? limit 1');
  const rows = db.prepare("select id, name from businesses where slug is null or slug=''").all();
  const now = Date.now();
  for (const row of rows) {
    const root = base(row.name);
    let slug = root;
    for (let i = 2; taken.get(slug, row.id) && i < 500; i += 1) slug = `${root}-${i}`;
    db.prepare('update businesses set slug=?, created_at=coalesce(created_at, ?) where id=?').run(slug, now, row.id);
  }
  db.prepare('update businesses set created_at=? where created_at is null').run(now);
  db.prepare('update businesses set trial_ends_at=? where trial_ends_at is null').run(now + 14 * 24 * 3600 * 1000);
}

db.exec(`
create index if not exists idx_bookings_biz_start on bookings(business_id, start_ts);
create index if not exists idx_bookings_biz_status_start on bookings(business_id, status, start_ts);
create index if not exists idx_bookings_biz_customer on bookings(business_id, customer, start_ts);
create index if not exists idx_messages_biz_customer on messages(business_id, customer, id);
create index if not exists idx_messages_biz_ts on messages(business_id, ts);
create unique index if not exists idx_messages_wamid on messages(wamid) where wamid is not null;
create index if not exists idx_webhook_events_ts on webhook_events(ts);
create index if not exists idx_outbox_due on outbox(status, next_attempt_at);
create index if not exists idx_outbox_business on outbox(business_id, id);
create index if not exists idx_contacts_business_phone on contacts(business_id, phone);
create index if not exists idx_resources_business on resources(business_id, active);
create index if not exists idx_hours_business_weekday on hours(business_id, weekday);
create index if not exists idx_holidays_business_date on holidays(business_id, date);
create index if not exists idx_waitlist_business on waitlist(business_id, status, created_at);
create index if not exists idx_bookings_resource_start on bookings(business_id, resource_id, start_ts);
-- The database, not application code, is the last line of defence against a
-- double booking (two API replicas can both pass the pre-check).
create unique index if not exists idx_bookings_slot_unique
  on bookings(business_id, resource_id, start_ts)
  where status='confirmed' and resource_id is not null;
create index if not exists idx_broadcasts_business on broadcasts(business_id, id);
create index if not exists idx_broadcast_recipients_broadcast on broadcast_recipients(broadcast_id, status);
create index if not exists idx_broadcast_recipients_outbox on broadcast_recipients(outbox_id);
create index if not exists idx_contact_tags_business_tag on contact_tags(business_id, tag);
create index if not exists idx_contact_tags_phone on contact_tags(business_id, phone);
create unique index if not exists idx_businesses_slug on businesses(slug);
create unique index if not exists idx_users_email on users(email);
create index if not exists idx_user_sessions_user on user_sessions(user_id);
create index if not exists idx_user_sessions_expires on user_sessions(expires_at);
create index if not exists idx_memberships_business on memberships(business_id);
create index if not exists idx_audit_business_ts on audit_log(business_id, ts);
create index if not exists idx_conv_state_status on conversation_state(business_id, status, updated_at);
create index if not exists idx_conv_state_assigned on conversation_state(business_id, assigned_user_id);
create index if not exists idx_conv_notes on conversation_notes(business_id, customer, id);
create index if not exists idx_canned_business on canned_responses(business_id, id);
create index if not exists idx_templates_business on message_templates(business_id, id);
create index if not exists idx_templates_meta on message_templates(meta_template_id);
create unique index if not exists idx_message_costs_outbox on message_costs(outbox_id) where outbox_id is not null;
create index if not exists idx_message_costs_business on message_costs(business_id, created_at);
create index if not exists idx_billing_events_business on billing_events(business_id, created_at);
create index if not exists idx_knowledge_business on knowledge_entries(business_id, id);
create index if not exists idx_flows_business on bot_flows(business_id, active, id);
`);

/** Drop dedupe rows older than the retention window. */
export function pruneWebhookEvents(retentionMs = 7 * 24 * 3600 * 1000) {
  return db.prepare('delete from webhook_events where ts < ?').run(Date.now() - retentionMs).changes;
}

export default db;
