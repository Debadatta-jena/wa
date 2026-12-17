// Worker: drains the durable outbox and queues booking reminders.
// Runs in-process by default; `ROLE=api` disables it, `npm run worker` runs it alone.
import db from './db-async.js';
import { config } from './config.js';
import { logger } from './logger.js';
import { metrics } from './metrics.js';
import { claimDue, complete, fail, backoffMs, recoverStuck, enqueue, pruneOutbox } from './outbox.js';
import { deliver, textPayload, templatePayload } from './whatsapp.js';
import { getContact, windowOpen } from './contacts.js';
import { formatInZone } from './time.js';
import { categoryForJob, recordMessageCost } from './costs.js';
import { decryptSecret } from './secrets.js';
import { runMaintenance } from './maintenance.js';
import { runTrialEmails } from './lifecycle.js';

const MAX_ATTEMPTS = Number(process.env.OUTBOX_MAX_ATTEMPTS) || 6;
const REMINDER_LOOKAHEAD_MS = 24 * 3600 * 1000;
const MAX_REMINDER_ATTEMPTS = 3;

const safeJson = (value) => {
  try {
    return JSON.parse(value) ?? {};
  } catch {
    return {};
  }
};

/** Mark a campaign finished once no recipient is still waiting in the outbox. */
async function settleBroadcast(broadcastId) {
  if (!broadcastId) return;
  const pending = await db
    .prepare("select count(*) as c from broadcast_recipients where broadcast_id=? and status='queued'")
    .get(broadcastId);
  if (Number(pending?.c) > 0) return;
  await db.prepare("update broadcasts set status='finished', finished_at=? where id=? and status='queued'").run(
    Date.now(),
    broadcastId,
  );
}

/** Record the terminal state of one campaign recipient (best effort). */
async function setRecipient(broadcastId, recipientId, status, error = null) {
  if (!broadcastId || !recipientId) return;
  await db.prepare(
    "update broadcast_recipients set status=?, error=? where id=? and broadcast_id=? and status in ('queued','failed')",
  ).run(
    status,
    error === null ? null : String(error).slice(0, 500),
    recipientId,
    broadcastId,
  );
  await settleBroadcast(broadcastId);
}

/** Send one claimed job and record the outcome. Never throws. */
export async function processJob(job) {
  const meta = job.meta ? safeJson(job.meta) : {};
  const business = await db.prepare('select * from businesses where id=?').get(job.business_id);

  if (!business) {
    await complete(job.id);
    await setRecipient(meta.broadcastId, meta.recipientId, 'failed', 'business no longer exists');
    logger.warn('outbox job dropped: business no longer exists', { jobId: job.id });
    metrics.inc('outbox_dropped');
    return 'dropped';
  }

  // Reminders are snapshots. By the time a job is claimed the booking may have
  // been cancelled, moved, or already started - never send a stale reminder.
  if (job.kind === 'reminder' && meta.bookingId) {
    const booking = await db
      .prepare('select id,status,start_ts from bookings where id=? and business_id=?')
      .get(meta.bookingId, business.id);
    const moved = meta.startTs != null && Number(booking?.start_ts) !== Number(meta.startTs);
    const stale =
      !booking ||
      booking.status !== 'confirmed' ||
      moved ||
      Number(booking.start_ts) <= Date.now();

    if (stale) {
      await complete(job.id);
      metrics.inc('reminders_stale_dropped');
      logger.info('reminder dropped: booking cancelled, moved or already started', {
        jobId: job.id,
        bookingId: meta.bookingId,
      });
      return 'dropped';
    }
  }

  // compliance: never send business-initiated messages to opted-out contacts
  if (job.kind === 'reminder') {
    const contact = await getContact(business.id, job.to_phone);
    if (contact?.opted_out) {
      await complete(job.id);
      if (meta.bookingId) await db.prepare('update bookings set remind_attempts=? where id=?').run(MAX_REMINDER_ATTEMPTS, meta.bookingId);
      metrics.inc('outbox_skipped_optout');
      logger.info('reminder skipped: contact opted out', { jobId: job.id });
      return 'skipped';
    }
  }

  // The audience was filtered at creation, but a contact may opt out while the
  // campaign is still draining. Approved templates are not exempt from consent.
  if (meta.broadcastId) {
    const contact = await getContact(business.id, job.to_phone);
    if (contact?.opted_out) {
      await complete(job.id);
      await setRecipient(meta.broadcastId, meta.recipientId, 'skipped', 'contact opted out');
      metrics.inc('outbox_skipped_optout');
      logger.info('broadcast recipient skipped: contact opted out', { jobId: job.id });
      return 'skipped';
    }
  }

  let payload;
  try {
    payload = JSON.parse(job.payload);
  } catch {
    payload = textPayload(job.to_phone, job.payload);
  }

  // Tenant tokens are encrypted at rest. If a tenant has a token row but it
  // cannot be decrypted (wrong key / tampered), fail closed: never silently
  // fall back to the platform token for a tenant that configured its own.
  const tenantToken = business.wa_token ? decryptSecret(business.wa_token) : null;
  const token = business.wa_token ? tenantToken : config.waToken;
  const result = await deliver({
    phoneNumberId: business.phone_number_id,
    token,
    payload,
  });

  if (result.ok) {
    await complete(job.id, { wamid: result.wamid });

    if (meta.messageId) {
      if (result.wamid) {
        try {
          await db.prepare("update messages set wamid=?, status='sent' where id=?").run(result.wamid, meta.messageId);
        } catch (err) {
          // a duplicate wamid must not fail the job
          logger.warn('could not link wamid to message', { jobId: job.id, error: err.message });
          await db.prepare("update messages set status='sent' where id=?").run(meta.messageId);
        }
      } else {
        await db.prepare("update messages set status='sent' where id=?").run(meta.messageId);
      }
    }

    if (meta.bookingId) {
      await db.prepare('update bookings set reminded_at=?, reminder_queued_at=null where id=?').run(Date.now(), meta.bookingId);
    }

    await setRecipient(meta.broadcastId, meta.recipientId, 'sent');

    // Demo-mode sends never reach Meta, so they carry no cost.
    if (!result.demo) {
      try {
        await recordMessageCost({
          businessId: business.id,
          outboxId: job.id,
          category: await categoryForJob(job, business),
          phone: job.to_phone,
        });
      } catch (err) {
        logger.warn('could not record message cost', { jobId: job.id, error: err.message });
      }
    }

    metrics.inc('outbox_sent');
    return 'sent';
  }

  const dead = job.attempts >= MAX_ATTEMPTS || result.retryable === false;
  await fail(job.id, { dead, error: result.error, nextAttemptAt: Date.now() + backoffMs(job.attempts) });
  metrics.inc(dead ? 'outbox_dead' : 'outbox_retry');

  if (dead) {
    if (meta.messageId) await db.prepare("update messages set status='failed' where id=?").run(meta.messageId);
    if (meta.bookingId) {
      await db.prepare(
        'update bookings set remind_attempts=coalesce(remind_attempts,0)+1, reminder_queued_at=null where id=?',
      ).run(meta.bookingId);
    }
    await setRecipient(meta.broadcastId, meta.recipientId, 'failed', result.error || 'send failed');
    logger.error('outbox job dead', new Error(result.error || 'unknown error'), { jobId: job.id, kind: job.kind });
  } else {
    logger.warn('outbox send failed, will retry', { jobId: job.id, attempts: job.attempts, error: result.error });
  }

  return dead ? 'dead' : 'retry';
}

/** Process up to `limit` due jobs. Returns how many were claimed. */
export async function runOnce({ limit = 10, now = Date.now() } = {}) {
  const jobs = await claimDue(limit, now);
  for (const job of jobs) {
    try {
      await processJob(job);
    } catch (err) {
      // A job left in 'sending' would be invisible until the next restart.
      // Record the failure and keep the queue moving.
      logger.error('outbox job crashed', err, { jobId: job.id });
      try {
        await fail(job.id, {
          dead: job.attempts >= MAX_ATTEMPTS,
          error: err?.message || String(err),
          nextAttemptAt: Date.now() + backoffMs(job.attempts),
        });
      } catch (recordErr) {
        logger.error('could not record outbox failure', recordErr, { jobId: job.id });
      }
    }
  }
  return jobs.length;
}

/**
 * Queue reminders for confirmed bookings starting within 24h.
 * Inside the 24h customer window: plain text. Outside: an approved template is REQUIRED
 * by Meta; if none is configured the reminder is skipped rather than silently failing.
 */
export async function runReminders(now = Date.now()) {
  const rows = await db
    .prepare(
      `select * from bookings
       where status='confirmed' and reminded_at is null and reminder_queued_at is null
         and coalesce(remind_attempts,0) < ? and start_ts > ? and start_ts < ?`,
    )
    .all(MAX_REMINDER_ATTEMPTS, now, now + REMINDER_LOOKAHEAD_MS);

  let queued = 0;
  let skipped = 0;

  for (const row of rows) {
    const business = await db.prepare('select * from businesses where id=?').get(row.business_id);
    if (!business) {
      await db.prepare("update bookings set status='cancelled' where id=?").run(row.id);
      continue;
    }

    const contact = await getContact(business.id, row.customer);
    if (contact?.opted_out) {
      await db.prepare('update bookings set remind_attempts=? where id=?').run(MAX_REMINDER_ATTEMPTS, row.id);
      skipped++;
      continue;
    }

    const when = formatInZone(business.timezone, row.start_ts, {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });
    const text = `⏰ Reminder: ${row.service} at ${business.name}, ${when}. Reply "cancel" if you can't make it.`;

    let payload;
    if (windowOpen(contact, now)) {
      payload = textPayload(row.customer, text);
    } else if (business.reminder_template_name) {
      // {{1}} service, {{2}} business name, {{3}} human-readable time
      payload = templatePayload(row.customer, business.reminder_template_name, business.reminder_template_lang, [
        row.service,
        business.name,
        when,
      ]);
    } else {
      await db.prepare('update bookings set remind_attempts=? where id=?').run(MAX_REMINDER_ATTEMPTS, row.id);
      logger.warn('reminder skipped: 24h window closed and no approved template configured', {
        bookingId: row.id,
        customer: row.customer,
      });
      metrics.inc('reminders_skipped_no_template');
      skipped++;
      continue;
    }

    await db.prepare('update bookings set reminder_queued_at=? where id=?').run(now, row.id);
    await enqueue({
      businessId: business.id,
      to: row.customer,
      kind: 'reminder',
      payload,
      meta: { bookingId: row.id, startTs: row.start_ts },
    });
    metrics.inc('reminders_queued');
    queued++;
  }

  return { candidates: rows.length, queued, skipped };
}

async function housekeeping(now) {
  // Same 7-day default as pruneWebhookEvents() in the SQLite module.
  await db.prepare('delete from webhook_events where ts < ?').run(now - 7 * 24 * 3600 * 1000);
  await pruneOutbox();
  await db.prepare('delete from sessions where updated < ?').run(now - 7 * 24 * 3600 * 1000);
  // Never delete contacts automatically: imported/opted-in contacts may never
  // have messaged the bot (last_inbound_at is null) and are still valid audience.
  try {
    await runMaintenance({ now });
  } catch (err) {
    logger.error('maintenance prune failed', err);
  }
  // Trial reminders: best effort, never blocks the outbox. Every send is
  // recorded so repeated ticks cannot spam the same customer.
  runTrialEmails({ now }).catch((err) => logger.error('trial emails failed', err));
}

let timer = null;
let running = false;
let lastHousekeeping = 0;
let kickQueued = false;

async function tick() {
  if (running) return;
  running = true;
  try {
    await runOnce({ limit: 10 });
    const now = Date.now();
    if (now - lastHousekeeping > 3600_000) {
      await housekeeping(now);
      lastHousekeeping = now;
    }
    await runReminders(now);
  } catch (err) {
    logger.error('worker tick failed', err);
  } finally {
    running = false;
  }
}

export function startWorker({ intervalMs = Number(process.env.WORKER_INTERVAL_MS) || 1000 } = {}) {
  if (timer) return { kick: () => {}, stop: () => {} };

  recoverStuck()
    .then((recovered) => {
      if (recovered) logger.warn('recovered stuck outbox jobs', { count: recovered });
    })
    .catch((err) => logger.error('could not recover stuck outbox jobs', err));

  timer = setInterval(tick, intervalMs);
  timer.unref?.();
  void tick();

  return {
    /** Send queued jobs now instead of waiting for the next interval. */
    kick() {
      if (kickQueued) return;
      kickQueued = true;
      setImmediate(() => {
        kickQueued = false;
        void tick();
      });
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}
