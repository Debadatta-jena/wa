import * as chrono from 'chrono-node';
import db from './db-async.js';
import { chat, classify } from './llm.js';
import { dateKey, formatInZone, zonedReferenceDate } from './time.js';
import { notifyWaitlist } from './waitlist.js';
import { newBookingReference } from './reference.js';
import { confidenceThreshold, handoffToHuman, retrieveKnowledge } from './knowledge.js';
import { matchFlow } from './flows.js';
import {
  conflicts,
  findSlot,
  fitsHours,
  isSlotOpen,
  nextSlots as nextSlotWindows,
  slotEpoch,
} from './schedule.js';

const MIN = 60000;
const SESSION_TTL = 30 * MIN;
const pad = (n) => String(n).padStart(2, '0');

// ---------- small helpers ----------
const norm = (s) => String(s ?? '').toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, '');
const model = (b) => b.model || process.env.OLLAMA_MODEL || 'llama3.2:3b';
const tzOf = (b) => b.timezone || undefined;

const fmt = (b, ts) =>
  formatInZone(tzOf(b), ts, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/** Short label for interactive buttons/lists (WhatsApp caps titles at 20-24 chars). */
const shortFmt = (b, ts) => formatInZone(tzOf(b), ts, { weekday: 'short', hour: '2-digit', minute: '2-digit' });

async function log(b, c, role, body) {
  try {
    const result = await db
      .prepare('insert into messages(business_id,customer,role,body,ts,author) values(?,?,?,?,?,?) returning id')
      .run(b.id, c, role, body, Date.now(), role === 'assistant' ? 'bot' : null);
    return Number(result.lastInsertRowid);
  } catch (err) {
    console.error('failed to log message', err.message);
    return null;
  }
}

/** Services come from a JSON column; never let bad data crash a conversation. */
export function svcs(b) {
  let parsed;
  try {
    parsed = JSON.parse(b?.services ?? '[]');
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  return parsed
    .filter((s) => s && typeof s.name === 'string' && s.name.trim())
    .map((s) => {
      const minutes = Math.round(Number(s.minutes));
      const buffer = Math.round(Number(s.buffer_minutes));
      const price = Number(s.price_cents);
      return {
        name: s.name.trim(),
        minutes: Number.isFinite(minutes) ? Math.min(Math.max(minutes, 5), 480) : 30,
        buffer_minutes: Number.isFinite(buffer) ? Math.min(Math.max(buffer, 0), 120) : 0,
        resource_ids: Array.isArray(s.resource_ids)
          ? [...new Set(s.resource_ids.map(Number).filter(Number.isInteger))]
          : [],
        ...(Number.isInteger(price) && price >= 0 ? { price_cents: price } : {}),
        aliases: Array.isArray(s.aliases) ? s.aliases.filter((a) => typeof a === 'string' && a.trim()) : [],
      };
    });
}

// ---------- session ----------
export async function getS(b, c) {
  const row = await db.prepare('select state,updated from sessions where business_id=? and customer=?').get(b.id, c);
  if (!row) return {};
  if (Date.now() - row.updated >= SESSION_TTL) {
    await db.prepare('delete from sessions where business_id=? and customer=?').run(b.id, c);
    return {};
  }
  try {
    const state = JSON.parse(row.state);
    return state && typeof state === 'object' ? state : {};
  } catch {
    return {};
  }
}

export async function setS(b, c, state) {
  await db
    .prepare(
      'insert into sessions(business_id,customer,state,updated) values(?,?,?,?) on conflict(business_id,customer) do update set state=excluded.state, updated=excluded.updated',
    )
    .run(b.id, c, JSON.stringify(state), Date.now());
}

// ---------- scheduling (thin, backwards-compatible wrappers) ----------
export async function inHours(b, start, end, resourceId = null) {
  return fitsHours(b, start, end, resourceId);
}

export async function isFree(b, start, end, excludeId = null) {
  return !(await conflicts(b, null, start, end, 0, excludeId));
}

/** Legacy helper: start timestamps only. */
export async function nextSlots(b, service, count = 3, excludeId = null) {
  const windows = await nextSlotWindows(b, service, { count, excludeId });
  return windows.map((slot) => slot.ts);
}

// ---------- intent detection ----------
// Order matters: "cancel my appointment" must never fall through to booking.
const RX_CANCEL = /\b(cancel|canceled|cancelled|canceling|cancelling)\b/i;
const RX_RESCHEDULE = /\breschedul\w*\b|\b(move|change|shift)\b[^.!?]{0,30}\b(appointment|booking|slot|time|it)\b/i;
const RX_LIST =
  /\bmy (bookings?|appointments?|sessions?)\b|\b(upcoming|existing) (booking|appointment)s?\b|\bwhat (have|do) i (have|booked)\b|\bwhen is my\b/i;
const RX_BOOK =
  /\b(book|books|booking|reserve|reservation)\b|\bappointment\b|\bschedul\w* (me|us|a|an)\b|\b(make|need|want|get|have) (an? )?(appointment|slot|booking)\b/i;

const namesService = (b, t) => {
  const q = norm(t);
  return svcs(b).some((svc) =>
    [svc.name, ...svc.aliases].some((n) => {
      const key = norm(n);
      return key.length > 1 && q.includes(key);
    }),
  );
};

const hasDate = (b, t) => {
  try {
    return chrono.parse(t, zonedReferenceDate(tzOf(b)), { forwardDate: true }).length > 0;
  } catch {
    return false;
  }
};

export async function detect(b, text) {
  if (RX_CANCEL.test(text)) return 'cancel';
  if (RX_RESCHEDULE.test(text)) return 'reschedule';
  if (RX_LIST.test(text)) return 'list';
  if (RX_BOOK.test(text)) return 'book';
  return classify(model(b), text);
}

// ---------- booking ----------
/** Insert a booking only if the slot is still free (immediate transaction = write lock). */
async function claimSlot(b, customer, service, start, end, resourceId) {
  const tx = db.transaction(async () => {
    await db.lock(b.id);
    let rid = resourceId;
    if (!(await isSlotOpen(b, service, start, end, { resourceId: rid }))) {
      const retry = await findSlot(b, service, start, end);
      if (!retry.ok) return false;
      rid = retry.resourceId;
    }
    await db.prepare(
      `insert into bookings(business_id,customer,service,start_ts,end_ts,resource_id,buffer_minutes,price_cents,reference,source,status)
       values(?,?,?,?,?,?,?,?,?,'whatsapp','confirmed')`,
    ).run(
      b.id,
      customer,
      service.name,
      start,
      end,
      rid,
      service.buffer_minutes || 0,
      Number.isInteger(service.price_cents) ? service.price_cents : null,
      newBookingReference(b),
    );
    return true;
  });
  try {
    return await tx.immediate();
  } catch (err) {
    // A concurrent claim lost the race: report "no slot" instead of crashing.
    if (String(err?.code).startsWith('SQLITE_CONSTRAINT') || err?.code === '23505') return false;
    throw err;
  }
}

/** Move an existing booking, ignoring its own old slot when checking conflicts. */
async function moveSlot(b, id, service, start, end, resourceId) {
  const tx = db.transaction(async () => {
    await db.lock(b.id);
    const row = await db
      .prepare("select start_ts,end_ts from bookings where id=? and business_id=? and status='confirmed'")
      .get(id, b.id);
    if (!row) return 'missing';

    let rid = resourceId;
    if (!(await isSlotOpen(b, service, start, end, { excludeId: id, resourceId: rid }))) {
      const retry = await findSlot(b, service, start, end, { excludeId: id });
      if (!retry.ok) return false;
      rid = retry.resourceId;
    }

    await db.prepare(
      `update bookings
       set start_ts=?, end_ts=?, service=?, resource_id=?, buffer_minutes=?, price_cents=?,
           reminded=0, reminded_at=null, remind_attempts=0, reminder_queued_at=null
       where id=?`,
    ).run(
      start,
      end,
      service.name,
      rid,
      service.buffer_minutes || 0,
      Number.isInteger(service.price_cents) ? service.price_cents : null,
      id,
    );
    return true;
  });
  try {
    return await tx.immediate();
  } catch (err) {
    if (String(err?.code).startsWith('SQLITE_CONSTRAINT') || err?.code === '23505') return false;
    throw err;
  }
}

async function addToWaitlist(b, c, service) {
  const existing = await db
    .prepare("select 1 from waitlist where business_id=? and customer=? and service=? and status='waiting'")
    .get(b.id, c, service);
  if (!existing) {
    await db.prepare('insert into waitlist(business_id,customer,service,status,created_at) values(?,?,?,?,?)').run(
      b.id,
      c,
      service,
      'waiting',
      Date.now(),
    );
  }
}

/** Read the day/time the customer actually stated, in business time. */
function interpretDate(b, text) {
  const parsed = chrono.parse(text, zonedReferenceDate(tzOf(b)), { forwardDate: true })[0];
  const out = {};
  if (!parsed) return out;

  const d = parsed.start.date();
  if (
    parsed.start.isCertain('day') ||
    parsed.start.isCertain('weekday') ||
    parsed.start.isCertain('month') ||
    parsed.start.isCertain('year')
  ) {
    out.day = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }
  if (parsed.start.isCertain('hour')) out.minutes = d.getHours() * 60 + d.getMinutes();
  return out;
}

export async function book(b, c, t, state = {}, ctx = {}) {
  const services = svcs(b);
  if (!services.length) {
    await setS(b, c, {});
    return "This business hasn't set up any bookable services yet. A team member will get back to you shortly.";
  }

  const p = { ...(state.pending || {}) };

  // keep the pending service in sync with the catalogue; never trust a corrupted session
  if (p.service && (typeof p.service !== 'object' || !p.service.name)) delete p.service;
  if (p.service) {
    const current = services.find((svc) => norm(svc.name) === norm(p.service.name));
    const minutes = Math.round(Number(p.service.minutes));
    p.service =
      current || {
        name: String(p.service.name),
        minutes: Number.isFinite(minutes) ? Math.min(Math.max(minutes, 5), 480) : 30,
        buffer_minutes: 0,
        resource_ids: [],
        aliases: [],
      };
  }
  if (typeof p.day === 'number') p.day = dateKey(tzOf(b), p.day); // pre-tz sessions

  // match the service by name or alias, tolerant of "hair cut" vs "Haircut"
  const q = norm(t);
  let best = { svc: null, score: 0 };
  for (const svc of services) {
    const score = [svc.name, ...svc.aliases].reduce((max, n) => {
      const key = norm(n);
      return key.length > 1 && q.includes(key) ? Math.max(max, key.length) : max;
    }, 0);
    if (score > best.score) best = { svc, score };
  }
  if (best.svc) p.service = best.svc;
  else if (!p.service && services.length === 1) p.service = services[0];

  Object.assign(p, interpretDate(b, t));

  if (!p.service) {
    await setS(b, c, { pending: p });
    ctx.quickReplies = services
      .slice(0, 10)
      .map((x) => ({ id: `svc:${x.name}`, title: x.name, description: `${x.minutes} min` }));
    return `Sure! Which service would you like?\n${services.map((x) => `• ${x.name} (${x.minutes} min)`).join('\n')}`;
  }
  if (!p.day) {
    await setS(b, c, { pending: p });
    return `Great, ${p.service.name}. Which day works for you?`;
  }
  if (p.minutes == null) {
    await setS(b, c, { pending: p });
    return 'And what time? (e.g. 3pm)';
  }

  const start = slotEpoch(tzOf(b), p.day, p.minutes);
  const end = start + p.service.minutes * MIN;
  const excludeId = p.rescheduleId ?? null;

  if (
    excludeId &&
    !(await db.prepare("select 1 from bookings where id=? and business_id=? and status='confirmed'").get(excludeId, b.id))
  ) {
    await setS(b, c, {});
    return 'That booking no longer exists. Would you like to book a new time?';
  }

  const slot = await findSlot(b, p.service, start, end, { excludeId });
  const result = slot.ok
    ? excludeId
      ? await moveSlot(b, excludeId, p.service, start, end, slot.resourceId)
      : await claimSlot(b, c, p.service, start, end, slot.resourceId)
    : false;

  if (result === 'missing') {
    await setS(b, c, {});
    return 'That booking no longer exists. Would you like to book a new time?';
  }

  if (!result) {
    const alt = await nextSlotWindows(b, p.service, { count: 3, excludeId });
    await setS(b, c, { pending: p }); // keep day/time so "what about 4pm?" just works
    if (alt.length) {
      ctx.quickReplies = alt.map(({ ts }) => ({
        id: `time:${ts}`,
        title: shortFmt(b, ts),
        description: fmt(b, ts),
      }));
      return `Sorry, ${fmt(b, start)} isn't available. Nearest openings:\n${alt
        .map(({ ts }) => `• ${fmt(b, ts)}`)
        .join('\n')}\nReply with the day and time you prefer.`;
    }
    await addToWaitlist(b, c, p.service.name);
    return `Sorry, ${fmt(b, start)} isn't available and there are no openings in the next 7 days. I've added you to the waitlist - a team member will contact you if a slot frees up.`;
  }

  await setS(b, c, {});
  return excludeId
    ? `✅ Moved! Your ${p.service.name} is now ${fmt(b, start)} at ${b.name}.`
    : `✅ Booked! ${p.service.name} on ${fmt(b, start)} at ${b.name}. Reply "cancel" to cancel it.`;
}

// ---------- other intents ----------
export async function cancel(b, c) {
  const row = await db
    .prepare(
      "select * from bookings where business_id=? and customer=? and status='confirmed' and start_ts>? order by start_ts limit 1",
    )
    .get(b.id, c, Date.now());
  await setS(b, c, {});
  if (!row) return "You don't have any upcoming bookings.";
  await db.prepare("update bookings set status='cancelled' where id=?").run(row.id);
  // The freed slot is offered to waiting customers (consent + 24h window checked).
  await notifyWaitlist(b, { service: row.service, freedTs: row.start_ts, excludePhone: c });
  return `Cancelled your ${row.service} on ${fmt(b, row.start_ts)}. Want to book another time?`;
}

export async function list(b, c) {
  const rows = await db
    .prepare(
      "select * from bookings where business_id=? and customer=? and status='confirmed' and start_ts>? order by start_ts",
    )
    .all(b.id, c, Date.now());
  return rows.length
    ? `Your upcoming bookings:\n${rows.map((r) => `• ${r.service} – ${fmt(b, r.start_ts)}`).join('\n')}\n\nReply "reschedule" to move one.`
    : "You don't have any upcoming bookings. Want to book one?";
}

export async function reschedule(b, c) {
  const row = await db
    .prepare(
      "select * from bookings where business_id=? and customer=? and status='confirmed' and start_ts>? order by start_ts limit 1",
    )
    .get(b.id, c, Date.now());
  if (!row) {
    await setS(b, c, {});
    return "You don't have an upcoming booking to move. Would you like to book one?";
  }
  const service =
    svcs(b).find((svc) => norm(svc.name) === norm(row.service)) || {
      name: row.service,
      minutes: Math.max(5, Math.round((row.end_ts - row.start_ts) / MIN)),
      buffer_minutes: row.buffer_minutes || 0,
      resource_ids: [],
      aliases: [],
    };
  await setS(b, c, { pending: { service, rescheduleId: row.id } });
  return `Sure — moving your ${row.service} (currently ${fmt(b, row.start_ts)}). Which day and time would you prefer?`;
}

/**
 * FAQ pipeline: owner flows -> knowledge base -> LLM (Ollama or cloud).
 * `ctx.allowHandoff === false` keeps a stateless caller (the public web chat)
 * from writing into a tenant's inbox.
 */
export async function answer(b, c, t, ctx = {}) {
  const canHandoff = ctx.allowHandoff !== false;
  const handoff = async (note) => {
    if (canHandoff) await handoffToHuman(b.id, c, note);
  };

  // 1. Deterministic keyword flow (owner-configured).
  const flow = await matchFlow(b.id, t);
  if (flow) {
    if (flow.buttons.length) {
      ctx.quickReplies = flow.buttons
        .slice(0, 3)
        .map((title, index) => ({ id: `flow_${flow.flow.id}_${index}`, title }));
    }
    return flow.body;
  }

  // 2. Knowledge base with a confidence threshold: answer without an LLM when
  //    the match is confident, otherwise fall through to the LLM or a handoff.
  const kb = await retrieveKnowledge(b.id, t);
  if (kb.best && kb.confidence >= confidenceThreshold()) return kb.best.answer;

  const history = (await db
    .prepare('select role,body from messages where business_id=? and customer=? order by id desc limit 6')
    .all(b.id, c))
    .reverse()
    .map((m) => ({ role: m.role, content: m.body }));

  const hours = await db
    .prepare('select weekday,opens,closes from hours where business_id=? and resource_id is null order by weekday,opens')
    .all(b.id);
  const hoursText = hours.length
    ? hours
        .map((h) => `day ${h.weekday} ${pad(Math.floor(h.opens / 60))}:${pad(h.opens % 60)}-${pad(Math.floor(h.closes / 60))}:${pad(h.closes % 60)}`)
        .join('; ')
    : `${b.open_hour}:00-${b.close_hour}:00`;

  const kbContext = kb.matches.length
    ? `\nPossibly relevant knowledge-base entries (use only if they fit the question):\n${kb.matches
        .map((match) => `Q: ${match.entry.question}\nA: ${match.entry.answer}`)
        .join('\n')}`
    : '';

  const system = `You are the WhatsApp assistant for "${b.name}". Be friendly and brief (max 3 sentences). Reply in the customer's language.
Only use the facts below. If you don't know, ${canHandoff ? 'say a team member will follow up' : 'say so and suggest contacting the business directly'}. Never invent prices or times.
Business info: ${String(b.info ?? '').slice(0, 2000)}
Services: ${svcs(b).map((x) => `${x.name} (${x.minutes} min${x.price_cents != null ? `, ${(x.price_cents / 100).toFixed(2)} ${b.currency || 'USD'}` : ''})`).join(', ') || 'none listed'}
Hours: ${hoursText}. Timezone: ${b.timezone || process.env.TZ || 'local'}.${kbContext}
If it fits, invite the customer to book by saying "book" plus a service and time.${
    canHandoff ? '' : '\nThis is a web chat preview: you cannot transfer to a person, so never promise that a human will join or follow up.'
  }`;

  try {
    const reply = await chat(model(b), [{ role: 'system', content: system }, ...history]);
    // The LLM itself signalled uncertainty: queue the thread for a human.
    if (canHandoff && /\b(team member|a human|someone from (our|the) team|follow up|get back to you)\b/i.test(reply)) {
      await handoff(`Low-confidence answer for: "${t.slice(0, 140)}"`);
    }
    return reply;
  } catch (err) {
    console.error('FAQ answer failed:', err.message);
    await handoff(`No confident answer (best match ${kb.confidence.toFixed(2)}) for: "${t.slice(0, 140)}"`);
    return canHandoff
      ? "I don't have a confident answer for that, so I've passed your question to a team member who will get back to you shortly."
      : "I don't have a confident answer for that. For anything else, please contact the business directly.";
  }
}

// ---------- entrypoint ----------
async function route(intent, b, c, t, state, ctx) {
  if (intent === 'book') return book(b, c, t, state, ctx);
  if (intent === 'cancel') return cancel(b, c);
  if (intent === 'reschedule') return reschedule(b, c);
  if (intent === 'list') return list(b, c);
  return answer(b, c, t, ctx);
}

/** Continue an in-progress booking without trapping the customer in it. */
async function continuePending(b, c, t, state, ctx) {
  // "stop" is intentionally NOT here: it is a WhatsApp opt-out keyword, handled upstream.
  if (/^(reset|never ?mind|forget it|abort|exit|cancel)$/i.test(t)) {
    await setS(b, c, {});
    return state.pending?.rescheduleId
      ? "No problem — I've stopped that change. Your existing booking is unchanged."
      : "No problem, I've stopped that request. How else can I help?";
  }
  if (RX_CANCEL.test(t) && !RX_BOOK.test(t)) return cancel(b, c);
  if (RX_LIST.test(t) && !RX_BOOK.test(t)) return list(b, c); // keep pending state
  if (RX_RESCHEDULE.test(t)) return reschedule(b, c);
  // a real question mid-flow should be answered, not force-fitted into a booking
  if (/\?\s*$/.test(t) && !hasDate(b, t) && !namesService(b, t)) return answer(b, c, t, ctx);
  return book(b, c, t, state, ctx);
}

/**
 * @param {object} ctx Optional out-parameter: `ctx.quickReplies` gets tappable options,
 *                     `ctx.replyMessageId` gets the id of the stored assistant message.
 */
export async function handle(b, c, text, ctx = {}) {
  const t = String(text ?? '').trim();
  const state = await getS(b, c);

  if (!t) return 'Sorry, I did not catch that. Could you type your message again?';

  await log(b, c, 'user', t);
  let reply;
  try {
    reply = state.pending
      ? await continuePending(b, c, t, state, ctx)
      : await route(await detect(b, t), b, c, t, state, ctx);
  } catch (err) {
    console.error('handle failed:', err);
    reply = 'Sorry, something went wrong on our side. A team member will get back to you shortly.';
  }
  ctx.replyMessageId = await log(b, c, 'assistant', reply);
  return reply;
}
