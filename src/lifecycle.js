// Lifecycle emails for subscription state changes (trial reminders).
// Runs from the worker's hourly housekeeping; every email is recorded so a
// customer never receives the same reminder twice. Customers without an owner
// email (or with mail not configured) are skipped silently.
import db from './db-async.js';
import { logger } from './logger.js';
import { mailConfigured, sendMail } from './mail.js';

const DAY_MS = 24 * 3600 * 1000;

/** Trial reminder kinds, ordered from earliest to latest. */
export const TRIAL_EMAIL_KINDS = ['trial_3d', 'trial_1d', 'trial_ended'];

function appLink(env) {
  const base = String(env.PUBLIC_APP_URL ?? '').trim().replace(/\/+$/, '');
  return base ? `${base}/billing` : 'the Billing page in your dashboard';
}

function emailFor(kind, business, env) {
  const name = business.name || 'your business';
  const link = appLink(env);
  if (kind === 'trial_3d') {
    return {
      subject: `Your trial ends in 3 days - ${name}`,
      text: `Your free trial for ${name} ends in 3 days.\n\nUpgrade any time to keep sending messages, adding staff and running campaigns: ${link}\n\nYour data stays safe either way - nothing is deleted when the trial ends.`,
    };
  }
  if (kind === 'trial_1d') {
    return {
      subject: `Your trial ends tomorrow - ${name}`,
      text: `Your free trial for ${name} ends tomorrow.\n\nUpgrade now so your team and customers are not interrupted: ${link}\n\nYour data stays safe either way - nothing is deleted when the trial ends.`,
    };
  }
  return {
    subject: `Your trial has ended - ${name}`,
    text: `Your free trial for ${name} has ended.\n\nThe bot and your existing data stay available, but new staff, contacts and broadcasts are blocked by plan limits. Upgrade to resume growing: ${link}\n\nYou can also reply to this email if you need help choosing a plan.`,
  };
}

/**
 * Send due trial reminders once. Returns { sent, failed, skipped? }.
 * `mailer` can be injected in tests; otherwise the configured provider is used.
 */
export async function runTrialEmails({
  now = Date.now(),
  env = process.env,
  db: database = db,
  mailer = null,
} = {}) {
  if (!mailer && !mailConfigured(env)) return { sent: 0, failed: 0, skipped: 'mail_not_configured' };

  const send = mailer ?? ((message) => sendMail({ ...message, env }));
  const rows = await database
    .prepare(
      `select b.id, b.name, b.plan, b.trial_ends_at,
              (select u.email from memberships m join users u on u.id = m.user_id
                where m.business_id = b.id and m.role = 'owner' and u.disabled_at is null
                order by m.created_at, u.id limit 1) as owner_email
         from businesses b
        where b.trial_ends_at is not null
          and b.trial_ends_at <= ?
          and b.trial_ends_at > ?
          and b.plan in ('trial', 'free')
          and (b.subscription_status is null or b.subscription_status not in ('active', 'trialing'))
        order by b.trial_ends_at`,
    )
    .all(now + 3 * DAY_MS, now - 30 * DAY_MS);

  const recorded = database.prepare(
    'insert into lifecycle_emails(business_id, kind, sent_at) values(?,?,?) on conflict (business_id, kind) do nothing',
  );
  const alreadySent = database.prepare('select 1 from lifecycle_emails where business_id=? and kind=?');

  let sent = 0;
  let failed = 0;
  for (const business of rows) {
    const kind =
      business.trial_ends_at <= now
        ? 'trial_ended'
        : business.trial_ends_at <= now + DAY_MS
          ? 'trial_1d'
          : 'trial_3d';
    if (!business.owner_email) continue;
    if (await alreadySent.get(business.id, kind)) continue;

    const message = emailFor(kind, business, env);
    try {
      const result = await send({ to: business.owner_email, ...message });
      if (result && result.ok === false) {
        failed += 1;
        logger.warn('trial email failed', { businessId: business.id, kind, error: result.error });
        continue;
      }
      await recorded.run(business.id, kind, now);
      sent += 1;
    } catch (err) {
      failed += 1;
      logger.warn('trial email failed', { businessId: business.id, kind, error: err?.message });
    }
  }
  return { sent, failed };
}

/** Forget trial reminders after an operator extends a trial or changes the plan. */
export async function resetTrialEmails(database, businessId) {
  return (
    await database
      .prepare("delete from lifecycle_emails where business_id=? and kind in ('trial_3d','trial_1d','trial_ended')")
      .run(businessId)
  ).changes;
}
