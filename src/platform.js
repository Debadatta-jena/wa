// Platform operator analytics: the SaaS owner's view across every tenant.
// Read-only aggregations over the existing tables. Business rows are selected
// column by column so WhatsApp credentials (wa_token, wa_waba_id, template
// config) can never leak through these endpoints.
import db from './db-async.js';
import { entitlement } from './billing.js';
import { usageSummary } from './costs.js';

const DAY_MS = 24 * 3600 * 1000;

/** Safe, non-secret business columns for the operator console. */
const BUSINESS_COLUMNS = `id, name, slug, phone_number_id, plan, subscription_status,
  trial_ends_at, currency, timezone, created_at`;

function mapBy(rows, key = 'business_id') {
  return new Map(rows.map((row) => [row[key], row]));
}

function num(value) {
  return Number(value) || 0;
}

async function messageStats() {
  const rows = await db
    .prepare(
      `select business_id,
         sum(case when role='user' then 1 else 0 end) as inbound,
         sum(case when role='assistant' then 1 else 0 end) as outbound,
         sum(case when role='assistant' and author='human' then 1 else 0 end) as outbound_human,
         sum(case when role='assistant' and author='bot' then 1 else 0 end) as outbound_bot,
         sum(case when role='assistant' and coalesce(author,'') not in ('human','bot') then 1 else 0 end) as outbound_other,
         max(ts) as last_message_at
       from messages group by business_id`,
    )
    .all();
  return mapBy(rows);
}

async function outboxStats() {
  const rows = await db
    .prepare(
      `select business_id,
         sum(case when status='pending' then 1 else 0 end) as pending,
         sum(case when status='sending' then 1 else 0 end) as sending,
         sum(case when status='sent' then 1 else 0 end) as sent,
         sum(case when status='failed' then 1 else 0 end) as failed,
         sum(case when status='dead' then 1 else 0 end) as dead
       from outbox group by business_id`,
    )
    .all();
  return mapBy(rows);
}

async function contactStats() {
  const rows = await db
    .prepare(
      `select business_id, count(*) as total,
         sum(case when opted_out=1 then 1 else 0 end) as opted_out
       from contacts group by business_id`,
    )
    .all();
  return mapBy(rows);
}

async function bookingStats(now = Date.now()) {
  const rows = await db
    .prepare(
      `select business_id, count(*) as total,
         sum(case when status='confirmed' then 1 else 0 end) as confirmed,
         sum(case when status!='confirmed' then 1 else 0 end) as cancelled,
         sum(case when status='confirmed' then coalesce(price_cents,0) else 0 end) as revenue_cents,
         sum(case when status='confirmed' and start_ts>=? then 1 else 0 end) as upcoming
       from bookings group by business_id`,
    )
    .all(now);
  return mapBy(rows);
}

async function costStats() {
  const rows = await db
    .prepare(
      `select business_id, count(*) as messages, coalesce(sum(cost_micros),0) as cost_micros
       from message_costs group by business_id`,
    )
    .all();
  return mapBy(rows);
}

async function membershipStats() {
  const rows = await db
    .prepare(
      `select business_id, count(*) as members,
         sum(case when role='owner' then 1 else 0 end) as owners
       from memberships group by business_id`,
    )
    .all();
  return mapBy(rows);
}

async function broadcastStats() {
  const rows = await db
    .prepare(
      `select b.business_id,
         count(distinct b.id) as broadcasts,
         coalesce(sum(case when r.status='sent' then 1 else 0 end),0) as recipients_sent,
         coalesce(sum(case when r.status='failed' then 1 else 0 end),0) as recipients_failed,
         coalesce(sum(case when r.status='skipped' then 1 else 0 end),0) as recipients_skipped,
         coalesce(sum(case when r.status='queued' then 1 else 0 end),0) as recipients_queued
       from broadcasts b left join broadcast_recipients r on r.broadcast_id=b.id
       group by b.business_id`,
    )
    .all();
  return mapBy(rows);
}

async function conversationStats() {
  const rows = await db
    .prepare(
      `select business_id,
         sum(case when status='open' then 1 else 0 end) as open,
         sum(case when status='pending' then 1 else 0 end) as pending,
         sum(case when status='resolved' then 1 else 0 end) as resolved
       from conversation_state group by business_id`,
    )
    .all();
  return mapBy(rows);
}

async function userRows() {
  const memberships = await db
    .prepare(
      `select m.user_id, m.business_id, m.role, b.name as business_name
       from memberships m join businesses b on b.id=m.business_id`,
    )
    .all();
  const users = await db
    .prepare('select id, email, name, created_at, disabled_at from users order by id')
    .all();
  return users.map((user) => ({
    ...user,
    memberships: memberships
      .filter((member) => member.user_id === user.id)
      .map(({ business_id, business_name, role }) => ({ business_id, business_name, role })),
  }));
}

async function tenantRows() {
  const businesses = await db.prepare(`select ${BUSINESS_COLUMNS} from businesses order by id`).all();
  const messages = (await messageStats());
  const outbox = (await outboxStats());
  const contacts = (await contactStats());
  const bookings = (await bookingStats());
  const costs = (await costStats());
  const members = (await membershipStats());
  const broadcasts = (await broadcastStats());
  const conversations = (await conversationStats());

  return businesses.map((business) => {
    const msg = messages.get(business.id) ?? {};
    const out = outbox.get(business.id) ?? {};
    const con = contacts.get(business.id) ?? {};
    const book = bookings.get(business.id) ?? {};
    const cost = costs.get(business.id) ?? {};
    const member = members.get(business.id) ?? {};
    const broadcast = broadcasts.get(business.id) ?? {};
    const conv = conversations.get(business.id) ?? {};
    return {
      ...business,
      members: num(member.members),
      owners: num(member.owners),
      bookings: num(book.total),
      bookings_confirmed: num(book.confirmed),
      bookings_cancelled: num(book.cancelled),
      bookings_upcoming: num(book.upcoming),
      revenue_cents: num(book.revenue_cents),
      contacts: num(con.total),
      contacts_opted_out: num(con.opted_out),
      messages: num(msg.inbound) + num(msg.outbound),
      messages_in: num(msg.inbound),
      messages_out: num(msg.outbound),
      messages_out_bot: num(msg.outbound_bot),
      messages_out_human: num(msg.outbound_human),
      broadcasts: num(broadcast.broadcasts),
      outbox_pending: num(out.pending),
      outbox_dead: num(out.dead),
      conversations_open: num(conv.open),
      conversations_pending: num(conv.pending),
      conversations_resolved: num(conv.resolved),
      cost_micros: num(cost.cost_micros),
      last_message_at: msg.last_message_at ?? null,
    };
  });
}

export async function platformOverview({ whatsappConfigured = false, webhookSignatureVerified = false } = {}) {
  const tenants = await tenantRows();
  const users = await userRows();
  const outboxRows = await db
    .prepare('select status, count(*) as c from outbox group by status')
    .all();
  const outbox = Object.fromEntries(outboxRows.map((row) => [row.status, Number(row.c) || 0]));
  const planCounts = await db
    .prepare(
      "select coalesce(plan,'free') as plan, count(*) as count from businesses group by coalesce(plan,'free') order by count desc, plan",
    )
    .all();
  const sum = (key) => tenants.reduce((total, row) => total + num(row[key]), 0);

  return {
    generated_at: Date.now(),
    totals: {
      businesses: tenants.length,
      users: users.length,
      bookings: sum('bookings'),
      revenue_cents: sum('revenue_cents'),
      contacts: sum('contacts'),
      messages: sum('messages'),
      messages_in: sum('messages_in'),
      messages_out: sum('messages_out'),
      cost_micros: sum('cost_micros'),
      outbox_pending: outbox.pending ?? 0,
      outbox_dead: outbox.dead ?? 0,
    },
    plan_counts: planCounts,
    businesses: tenants,
    users,
    service: {
      whatsapp_configured: Boolean(whatsappConfigured),
      webhook_signature_verified: Boolean(webhookSignatureVerified),
    },
  };
}

export async function platformAccounts() {
  const now = Date.now();
  const sessions = mapBy(
    await db
      .prepare(
        `select user_id, count(*) as active_sessions, max(last_seen_at) as last_seen_at
         from user_sessions where expires_at>? group by user_id`,
      )
      .all(now),
    'user_id',
  );
  const accounts = (await userRows()).map((user) => {
    const session = sessions.get(user.id) ?? {};
    return {
      ...user,
      active_sessions: num(session.active_sessions),
      last_seen_at: session.last_seen_at ?? null,
    };
  });
  return { generated_at: now, accounts };
}

/**
 * Per-tenant billing state plus the Stripe event history we stored. Amounts
 * mirror Stripe invoices exactly; when nothing was recorded we return zeros
 * instead of guessing a price.
 */
export async function platformBilling({ limit = 100, stripeConfigured = false } = {}) {
  const tenantRowsRaw = await db
    .prepare(
      `select id, name, slug, plan, subscription_status, trial_ends_at, currency,
         case when stripe_customer_id is not null then 1 else 0 end as stripe_customer_linked,
         case when stripe_subscription_id is not null then 1 else 0 end as stripe_subscription_linked
       from businesses order by id`,
    )
    .all();
  const tenants = tenantRowsRaw.map((business) => ({
    ...business,
    stripe_customer_linked: Boolean(business.stripe_customer_linked),
    stripe_subscription_linked: Boolean(business.stripe_subscription_linked),
    entitlement: entitlement(business),
  }));

  const statusCounts = await db
    .prepare(
      `select coalesce(subscription_status,'none') as status, count(*) as count
       from businesses group by coalesce(subscription_status,'none') order by count desc, status`,
    )
    .all();
  const planCounts = await db
    .prepare(
      "select coalesce(plan,'free') as plan, count(*) as count from businesses group by coalesce(plan,'free') order by count desc, plan",
    )
    .all();
  const invoiceTotals = await db
    .prepare(
      `select coalesce(currency,'USD') as currency,
         sum(case when type='invoice.paid' then coalesce(amount_cents,0) else 0 end) as paid_cents,
         sum(case when type='invoice.payment_failed' then coalesce(amount_cents,0) else 0 end) as failed_cents,
         count(*) as events
       from billing_events group by coalesce(currency,'USD') order by currency`,
    )
    .all();
  const events = await db
    .prepare(
      `select e.id, e.business_id, b.name as business_name, e.type, e.object_id,
         e.amount_cents, e.currency, e.status, e.created_at
       from billing_events e left join businesses b on b.id=e.business_id
       order by e.id desc limit ?`,
    )
    .all(Math.min(Math.max(Number(limit) || 100, 1), 500));

  const now = Date.now();
  const trialEndingSoon = await db
    .prepare('select count(*) as c from businesses where trial_ends_at>? and trial_ends_at<=?')
    .get(now, now + 7 * DAY_MS).c;

  return {
    generated_at: now,
    stripe_configured: Boolean(stripeConfigured),
    plan_counts: planCounts,
    status_counts: statusCounts,
    trial_ending_soon: num(trialEndingSoon),
    invoice_totals: invoiceTotals,
    tenants,
    events,
    note: 'Invoice amounts come from stored Stripe webhook events. Without Stripe configured, plan and trial status are shown as-is and no revenue is inferred.',
  };
}

function resolveWindow({ from, to, days = 30 } = {}) {
  const now = Date.now();
  const start =
    from !== undefined && from !== null && from !== '' && Number.isFinite(Number(from))
      ? Number(from)
      : now - Math.min(Math.max(Number(days) || 30, 1), 365) * DAY_MS;
  const end =
    to !== undefined && to !== null && to !== '' && Number.isFinite(Number(to)) ? Number(to) : now + 60_000;
  return { start, end };
}

function dayKey(ts) {
  return new Date(ts).toISOString().slice(0, 10);
}

/** Daily inbound/outbound message counts over the window, zero-filled (UTC days). */
async function dailySeries(businessId, start, end) {
  // Integer day index instead of date(ts/1000,'unixepoch'): the same expression
  // works in SQLite and PostgreSQL, and the key is formatted in JS below.
  const rows = await db
    .prepare(
      `select cast(ts / 86400000 as integer) as day_index,
         sum(case when role='user' then 1 else 0 end) as inbound,
         sum(case when role='assistant' then 1 else 0 end) as outbound
       from messages where business_id=? and ts>=? and ts<=?
       group by cast(ts / 86400000 as integer) order by day_index`,
    )
    .all(businessId, start, end);
  const byDay = new Map(rows.map((row) => [dayKey(row.day_index * DAY_MS), row]));
  const series = [];
  const last = Math.min(end, Date.now());
  const days = Math.min(Math.ceil((last - start) / DAY_MS) + 1, 90);
  for (let index = days - 1; index >= 0; index -= 1) {
    const day = dayKey(last - index * DAY_MS);
    const row = byDay.get(day);
    series.push({ day, inbound: num(row?.inbound), outbound: num(row?.outbound) });
  }
  return series;
}

/**
 * Everything the operator console shows for one tenant: profile, team,
 * activity in the window, Meta usage/cost estimate and billing history.
 * Returns null for an unknown business id.
 */
export async function tenantDetail(businessId, { from, to, days = 30 } = {}) {
  const business = await db
    .prepare(`select ${BUSINESS_COLUMNS} from businesses where id=?`)
    .get(Number(businessId));
  if (!business) return null;

  const { start, end } = resolveWindow({ from, to, days });
  const id = business.id;

  const inWindow = await db
    .prepare(
      `select
         coalesce(sum(case when role='user' then 1 else 0 end),0) as inbound,
         coalesce(sum(case when role='assistant' then 1 else 0 end),0) as outbound,
         coalesce(sum(case when role='assistant' and author='human' then 1 else 0 end),0) as outbound_human,
         coalesce(sum(case when role='assistant' and author='bot' then 1 else 0 end),0) as outbound_bot
       from messages where business_id=? and ts>=? and ts<=?`,
    )
    .get(id, start, end);

  const outboxWindow = mapBy(
    await db
      .prepare(
        `select status, count(*) as c from outbox
         where business_id=? and created_at>=? and created_at<=? group by status`,
      )
      .all(id, start, end),
    'status',
  );
  const outboxBacklog = mapBy(
    await db.prepare('select status, count(*) as c from outbox where business_id=? group by status').all(id),
    'status',
  );
  const outboxCounts = (map) => ({
    pending: num(map.get('pending')?.c),
    sending: num(map.get('sending')?.c),
    sent: num(map.get('sent')?.c),
    failed: num(map.get('failed')?.c),
    dead: num(map.get('dead')?.c),
  });

  const bookingsWindow = await db
    .prepare(
      `select count(*) as total,
         coalesce(sum(case when status='confirmed' then 1 else 0 end),0) as confirmed,
         coalesce(sum(case when status='confirmed' then coalesce(price_cents,0) else 0 end),0) as revenue_cents
       from bookings where business_id=? and start_ts>=? and start_ts<=?`,
    )
    .get(id, start, end);
  const bookingsAll = await db
    .prepare(
      `select count(*) as total,
         coalesce(sum(case when status='confirmed' then 1 else 0 end),0) as confirmed,
         coalesce(sum(case when status='confirmed' then coalesce(price_cents,0) else 0 end),0) as revenue_cents
       from bookings where business_id=?`,
    )
    .get(id);

  const contacts = (await contactStats()).get(id) ?? {};
  const broadcasts = (await broadcastStats()).get(id) ?? {};
  const conversations = (await conversationStats()).get(id) ?? {};
  const team = await db
    .prepare(
      `select m.user_id, m.role, u.email, u.name, u.disabled_at
       from memberships m join users u on u.id=m.user_id
       where m.business_id=?
       order by case when m.role='owner' then 0 else 1 end, u.email`,
    )
    .all(id);
  const assets = {
    templates: num((await db.prepare('select count(*) as c from message_templates where business_id=?').get(id)).c),
    knowledge_entries: num((await db.prepare('select count(*) as c from knowledge_entries where business_id=?').get(id)).c),
    flows: num((await db.prepare('select count(*) as c from bot_flows where business_id=?').get(id)).c),
    canned_responses: num((await db.prepare('select count(*) as c from canned_responses where business_id=?').get(id)).c),
  };

  const billing = {
    plan: business.plan || 'free',
    subscription_status: business.subscription_status || null,
    trial_ends_at: business.trial_ends_at || null,
    entitlement: entitlement(business),
    stripe_customer_linked: Boolean(
      await db.prepare('select 1 as x from businesses where id=? and stripe_customer_id is not null').get(id),
    ),
    stripe_subscription_linked: Boolean(
      await db.prepare('select 1 as x from businesses where id=? and stripe_subscription_id is not null').get(id),
    ),
    events: await db
      .prepare(
        `select type, object_id, amount_cents, currency, status, created_at
         from billing_events where business_id=? order by id desc limit 50`,
      )
      .all(id),
  };

  return {
    generated_at: Date.now(),
    window: { from: start, to: end },
    business,
    team,
    assets,
    activity: {
      messages_in: num(inWindow.inbound),
      messages_out: num(inWindow.outbound),
      messages_out_bot: num(inWindow.outbound_bot),
      messages_out_human: num(inWindow.outbound_human),
      daily: await dailySeries(id, start, end),
      outbox_window: outboxCounts(outboxWindow),
      outbox_backlog: outboxCounts(outboxBacklog),
      bookings_window: {
        total: num(bookingsWindow.total),
        confirmed: num(bookingsWindow.confirmed),
        revenue_cents: num(bookingsWindow.revenue_cents),
      },
      bookings_all_time: {
        total: num(bookingsAll.total),
        confirmed: num(bookingsAll.confirmed),
        revenue_cents: num(bookingsAll.revenue_cents),
      },
      contacts: { total: num(contacts.total), opted_out: num(contacts.opted_out) },
      broadcasts: {
        total: num(broadcasts.broadcasts),
        recipients_sent: num(broadcasts.recipients_sent),
        recipients_failed: num(broadcasts.recipients_failed),
        recipients_skipped: num(broadcasts.recipients_skipped),
        recipients_queued: num(broadcasts.recipients_queued),
      },
      conversations: {
        open: num(conversations.open),
        pending: num(conversations.pending),
        resolved: num(conversations.resolved),
      },
    },
    usage: await usageSummary(id, { from: start, to: end }),
    billing,
  };
}
