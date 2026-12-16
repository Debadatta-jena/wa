import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';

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

// carry over the old boolean flag so we never re-send reminders that already went out
db.exec('update bookings set reminded_at = start_ts where reminded = 1 and reminded_at is null');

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
`);

/** Drop dedupe rows older than the retention window. */
export function pruneWebhookEvents(retentionMs = 7 * 24 * 3600 * 1000) {
  return db.prepare('delete from webhook_events where ts < ?').run(Date.now() - retentionMs).changes;
}

export default db;
