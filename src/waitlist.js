// Waitlist outreach: when a booking is cancelled, tell waiting customers that
// a slot opened. Consent and the 24-hour Meta window are checked per contact;
// outside the window nothing is sent (no waitlist template exists yet).
import db from './db-async.js';
import { getContact, windowOpen } from './contacts.js';
import { enqueue } from './outbox.js';
import { textPayload } from './whatsapp.js';
import { metrics } from './metrics.js';
import { formatInZone } from './time.js';

export async function notifyWaitlist(
  business,
  { service = null, freedTs = null, excludePhone = null, limit = 5, now = Date.now() } = {},
) {
  if (!business?.id) return { candidates: 0, notified: 0, skipped: 0 };

  const rows = await db
    .prepare("select * from waitlist where business_id=? and status='waiting' order by created_at limit ?")
    .all(business.id, limit);

  let notified = 0;
  let skipped = 0;
  for (const row of rows) {
    if (excludePhone && row.customer === excludePhone) {
      skipped += 1;
      continue;
    }
    const contact = await getContact(business.id, row.customer);
    if (!contact || contact.opted_out || !windowOpen(contact, now)) {
      skipped += 1;
      continue;
    }

    const when = freedTs
      ? formatInZone(business.timezone || undefined, freedTs, {
          weekday: 'short',
          day: 'numeric',
          month: 'short',
          hour: '2-digit',
          minute: '2-digit',
        })
      : null;
    const text =
      `Good news from ${business.name}: a slot just opened` +
      `${service ? ` for ${service}` : ''}${when ? ` on ${when}` : ''}. ` +
      `Reply here to book it - it is first come, first served.`;

    await enqueue({
      businessId: business.id,
      to: row.customer,
      kind: 'waitlist',
      payload: textPayload(row.customer, text),
      meta: { waitlistId: row.id },
    });
    await db.prepare("update waitlist set status='notified', notified_at=? where id=?").run(now, row.id);
    metrics.inc('waitlist_notified');
    notified += 1;
  }

  if (skipped) metrics.inc('waitlist_skipped', skipped);
  return { candidates: rows.length, notified, skipped };
}
