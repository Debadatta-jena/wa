// Contacts, opt-in/opt-out and the WhatsApp 24-hour customer service window.
import db from './db-async.js';

export const WINDOW_MS = 24 * 3600 * 1000;
export const HUMAN_PAUSE_MINUTES = Math.max(1, Number(process.env.HUMAN_TAKEOVER_MINUTES) || 60);

// Meta requires honouring opt-out keywords. "stop" must never be swallowed by the bot.
const OPT_OUT = /^(stop|stop all|unsubscribe|opt[\s-]?out|remove me|do not (message|contact) me|band karo)$/i;
const OPT_IN = /^(start|unstop|subscribe|opt[\s-]?in)$/i;

export async function getContact(businessId, phone) {
  return (await db.prepare('select * from contacts where business_id=? and phone=?').get(businessId, phone)) || null;
}

/** Record an inbound message, creating or refreshing the contact. */
export async function touchContact(businessId, phone, name = null) {
  const now = Date.now();
  await db.prepare(
    `insert into contacts(business_id, phone, name, last_inbound_at, created_at)
     values(?,?,?,?,?)
     on conflict(business_id, phone) do update set
       last_inbound_at=excluded.last_inbound_at,
       name=coalesce(excluded.name, contacts.name)`,
  ).run(businessId, String(phone), name ? String(name).slice(0, 120) : null, now, now);
  return getContact(businessId, phone);
}

/** Create a contact row without pretending the customer messaged us. */
export async function ensureContact(businessId, phone) {
  await db.prepare(
    `insert into contacts(business_id, phone, created_at) values (?,?,?)
     on conflict(business_id, phone) do nothing`,
  ).run(businessId, String(phone), Date.now());
  return getContact(businessId, phone);
}

export async function setOptOut(businessId, phone, out) {
  // Only an existing contact can be updated; create it if a bare STOP arrives first.
  await ensureContact(businessId, phone);
  await db.prepare('update contacts set opted_out=? where business_id=? and phone=?').run(out ? 1 : 0, businessId, String(phone));
  return getContact(businessId, phone);
}

/**
 * 'out' | 'in' | null.
 * Meta users often type "STOP." / "Stop!" / "unsubscribe, please" - trailing
 * punctuation must not stop the keyword from being honoured.
 */
export function classifyOptOut(text) {
  const t = String(text ?? '')
    .trim()
    .replace(/[\s.!?,;:…]+$/u, '');
  if (!t) return null;
  if (OPT_OUT.test(t)) return 'out';
  if (OPT_IN.test(t)) return 'in';
  return null;
}

/** The 24h window is open when the customer messaged us within the last 24h. */
export function windowOpen(contact, now = Date.now()) {
  return Boolean(contact?.last_inbound_at && now - Number(contact.last_inbound_at) < WINDOW_MS);
}

/** After a staff reply the bot goes quiet for this contact, so humans can take over. */
export async function pauseAutomation(businessId, phone, minutes = HUMAN_PAUSE_MINUTES) {
  // Never set last_inbound_at here: a business-initiated message must not open
  // the 24h window in our own records.
  await ensureContact(businessId, phone);
  await db.prepare('update contacts set automation_paused_until=? where business_id=? and phone=?').run(
    Date.now() + Math.max(1, Number(minutes) || HUMAN_PAUSE_MINUTES) * 60000,
    businessId,
    String(phone),
  );
  return getContact(businessId, phone);
}

export async function resumeAutomation(businessId, phone) {
  await db.prepare('update contacts set automation_paused_until=null where business_id=? and phone=?').run(
    businessId,
    String(phone),
  );
  return getContact(businessId, phone);
}

export function automationPaused(contact, now = Date.now()) {
  return Boolean(contact?.automation_paused_until && Number(contact.automation_paused_until) > now);
}