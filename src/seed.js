import db from './db.js';
import { uniqueSlug } from './slug.js';

// Idempotent demo tenant for /simulate and local testing: remove the old demo
// data first so re-seeding leaves no orphaned bookings/messages behind.
const existing = db.prepare('select id from businesses where phone_number_id=?').get('demo');
if (existing) {
  db.prepare('delete from bookings where business_id=?').run(existing.id);
  db.prepare('delete from sessions where business_id=?').run(existing.id);
  db.prepare('delete from messages where business_id=?').run(existing.id);
  db.prepare('delete from outbox where business_id=?').run(existing.id);
  db.prepare(
    'delete from broadcast_recipients where broadcast_id in (select id from broadcasts where business_id=?)',
  ).run(existing.id);
  db.prepare('delete from broadcasts where business_id=?').run(existing.id);
  db.prepare('delete from contacts where business_id=?').run(existing.id);
  db.prepare('delete from conversation_state where business_id=?').run(existing.id);
  db.prepare('delete from conversation_notes where business_id=?').run(existing.id);
  db.prepare('delete from canned_responses where business_id=?').run(existing.id);
  db.prepare('delete from contact_tags where business_id=?').run(existing.id);
  db.prepare('delete from waitlist where business_id=?').run(existing.id);
  db.prepare('delete from holidays where business_id=?').run(existing.id);
  db.prepare('delete from hours where business_id=?').run(existing.id);
  db.prepare('delete from resources where business_id=?').run(existing.id);
  db.prepare('delete from invitations where business_id=?').run(existing.id);
  db.prepare('delete from memberships where business_id=?').run(existing.id);
  db.prepare('delete from audit_log where business_id=?').run(existing.id);
  db.prepare('delete from businesses where id=?').run(existing.id);
}

const result = db
  .prepare(
    "insert into businesses(name,phone_number_id,info,services,open_hour,close_hour,slot_minutes,days,timezone,model,currency,slug,created_at,plan,trial_ends_at) values(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
  )
  .run(
    'Glow Studio',
    'demo',
    'Salon and wellness studio at 12 Main Street. Walk-ins welcome. Haircut costs 20 USD, Facial 35 USD, Massage 50 USD. Closed Sundays.',
    JSON.stringify([
      { name: 'Haircut', minutes: 30, price_cents: 2000, aliases: ['hair cut', 'trim', 'fade'] },
      { name: 'Facial', minutes: 60, price_cents: 3500, aliases: ['face'] },
      { name: 'Massage', minutes: 60, price_cents: 5000, aliases: ['deep tissue'] },
    ]),
    9,
    18,
    30,
    '1,2,3,4,5,6',
    'Asia/Kolkata',
    null,
    'USD',
    uniqueSlug(db, 'Glow Studio'),
    Date.now(),
    'free',
    null,
  );

// Two staff, business-wide 09:00-18:00 Monday-Saturday, closed Monday next week.
const businessId = Number(result.lastInsertRowid);
db.prepare('insert into resources(business_id,name,active,created_at) values(?,?,1,?)').run(
  businessId,
  'Priya',
  Date.now(),
);
db.prepare('insert into resources(business_id,name,active,created_at) values(?,?,1,?)').run(
  businessId,
  'Sam',
  Date.now(),
);
const insertHours = db.prepare('insert into hours(business_id,resource_id,weekday,opens,closes) values(?,?,?,?,?)');
for (const weekday of [1, 2, 3, 4, 5, 6]) {
  insertHours.run(businessId, null, weekday, 540, 1080);
}

// ---------------------------------------------------------------------------
// Demo history so the dashboard shows real numbers on first open. Everything
// is relative to "now", so re-seeding always produces a fresh 30-day window.
// ---------------------------------------------------------------------------
const DAY = 86_400_000;
const now = Date.now();
/** 10:00-17:00 IST on a day offset from today, as epoch ms. */
const slot = (offsetDays, hourIst) => {
  const day = new Date(now + offsetDays * DAY);
  day.setUTCHours(0, 0, 0, 0);
  return day.getTime() + Math.round((hourIst - 5.5) * 3600_000);
};

const contacts = [
  { phone: '919800000001', name: 'Aarav', tags: ['vip', 'regular'] },
  { phone: '919800000002', name: 'Diya', tags: ['regular'] },
  { phone: '919800000003', name: 'Kabir', tags: ['new'] },
  { phone: '919800000004', name: 'Meera', tags: [] },
  { phone: '919800000005', name: 'Rohan', tags: ['regular'] },
  { phone: '919800000006', name: 'Sara', tags: ['vip'] },
];
const insertContact = db.prepare(
  'insert into contacts(business_id,phone,name,opted_out,last_inbound_at,created_at) values(?,?,?,?,?,?)',
);
const insertTag = db.prepare(
  'insert into contact_tags(business_id,phone,tag,created_at) values(?,?,?,?)',
);
for (const [index, contact] of contacts.entries()) {
  const createdAt = slot(-(18 - index * 3), 11);
  insertContact.run(businessId, contact.phone, contact.name, 0, slot(-(index % 4), 10 + index), createdAt);
  for (const tag of contact.tags) insertTag.run(businessId, contact.phone, tag, createdAt);
}

const services = {
  Haircut: { minutes: 30, price: 2000 },
  Facial: { minutes: 60, price: 3500 },
  Massage: { minutes: 60, price: 5000 },
};
const bookings = [
  { offset: 0, hour: 12, service: 'Haircut', customer: 'Aarav', status: 'confirmed' },
  { offset: 0, hour: 15, service: 'Facial', customer: 'Diya', status: 'confirmed' },
  { offset: -1, hour: 11, service: 'Massage', customer: 'Sara', status: 'confirmed' },
  { offset: -3, hour: 10, service: 'Haircut', customer: 'Rohan', status: 'confirmed' },
  { offset: -4, hour: 16, service: 'Facial', customer: 'Meera', status: 'confirmed' },
  { offset: -6, hour: 13, service: 'Haircut', customer: 'Kabir', status: 'confirmed' },
  { offset: -8, hour: 14, service: 'Massage', customer: 'Aarav', status: 'confirmed' },
  { offset: -10, hour: 12, service: 'Haircut', customer: 'Diya', status: 'cancelled' },
  { offset: -13, hour: 17, service: 'Facial', customer: 'Sara', status: 'confirmed' },
  { offset: -17, hour: 11, service: 'Haircut', customer: 'Meera', status: 'confirmed' },
  { offset: 2, hour: 10, service: 'Massage', customer: 'Rohan', status: 'confirmed' },
  { offset: 4, hour: 14, service: 'Haircut', customer: 'Kabir', status: 'confirmed' },
];
const insertBooking = db.prepare(
  `insert into bookings(business_id,customer,service,start_ts,end_ts,status,price_cents,resource_id,buffer_minutes)
   values(?,?,?,?,?,?,?,?,0)`,
);
for (const [index, booking] of bookings.entries()) {
  const start = slot(booking.offset, booking.hour);
  const minutes = services[booking.service].minutes;
  const phone = contacts.find((contact) => contact.name === booking.customer)?.phone ?? '919800000000';
  insertBooking.run(
    businessId,
    phone,
    booking.service,
    start,
    start + minutes * 60_000,
    booking.status,
    services[booking.service].price,
    (index % 2) + 1,
  );
}

const insertMessage = db.prepare(
  'insert into messages(business_id,customer,role,body,ts,author,status) values(?,?,?,?,?,?,?)',
);
const conversations = [
  {
    phone: '919800000001',
    offset: -1,
    turns: [
      ['user', 'Hi, can I book a haircut tomorrow?', 9],
      ['assistant', 'Of course! We have 11:00 and 15:00 open tomorrow. Which suits you?', 9],
      ['user', '11:00 please', 10],
      ['assistant', 'Booked: Haircut tomorrow at 11:00 with Priya. See you then!', 10],
    ],
  },
  {
    phone: '919800000002',
    offset: 0,
    turns: [
      ['user', 'How much is a facial?', 10],
      ['assistant', 'A facial is 35 USD and takes about 60 minutes. Want me to check availability?', 10],
      ['user', 'Yes please, this afternoon', 11],
      ['assistant', 'I booked you a facial today at 15:00 with Sam. Anything else?', 11],
    ],
  },
  {
    phone: '919800000003',
    offset: -2,
    turns: [
      ['user', 'Do you do deep tissue massage?', 12],
      ['assistant', 'Yes, our massage is 50 USD for 60 minutes, deep tissue included.', 12],
      ['user', 'Great, I will come by this week', 13],
    ],
  },
  {
    phone: '919800000004',
    offset: -4,
    turns: [
      ['user', 'I need to cancel my facial', 15],
      ['assistant', 'No problem, your facial booking has been cancelled. Want to rebook for another day?', 15],
    ],
  },
  {
    phone: '919800000005',
    offset: -6,
    turns: [
      ['user', 'What time do you open on Saturday?', 8],
      ['assistant', 'We are open Saturday from 09:00 to 18:00. Shall I book you in?', 9],
    ],
  },
];
for (const conversation of conversations) {
  for (const [role, body, hour] of conversation.turns) {
    insertMessage.run(
      businessId,
      conversation.phone,
      role,
      body,
      slot(conversation.offset, hour),
      role === 'assistant' ? 'bot' : null,
      role === 'assistant' ? 'delivered' : null,
    );
  }
}

// One finished campaign so the overview and broadcasts page have real data.
const campaign = db
  .prepare(
    'insert into broadcasts(business_id,name,template_name,template_lang,params,audience,status,total,created_at,started_at,finished_at) values(?,?,?,?,?,?,?,?,?,?,?)',
  )
  .run(
    businessId,
    'Weekend offer',
    'weekend_offer',
    'en_US',
    JSON.stringify(['Glow Studio', '20% off']),
    JSON.stringify({ type: 'all', count: 4 }),
    'finished',
    4,
    slot(-5, 18),
    slot(-5, 18),
    slot(-5, 18),
  );
const insertRecipient = db.prepare(
  'insert into broadcast_recipients(broadcast_id,business_id,phone,status,error,created_at) values(?,?,?,?,?,?)',
);
for (const [index, phone] of ['919800000001', '919800000002', '919800000003', '919800000004'].entries()) {
  insertRecipient.run(
    campaign.lastInsertRowid,
    businessId,
    phone,
    index === 3 ? 'failed' : 'sent',
    index === 3 ? 'window_closed' : null,
    slot(-5, 18),
  );
}

// Reusable replies for the shared team inbox.
const canned = [
  ['Opening hours', 'We are open Monday to Saturday, 9:00-18:00. Reply "book" with a service and time to reserve a slot.'],
  ['Directions', 'We are at 12 Main Street, first floor. Free parking is available behind the building.'],
  ['Cancellation policy', 'You can cancel or reschedule any time up to 2 hours before your appointment - just reply "cancel".'],
];
const insertCanned = db.prepare(
  'insert into canned_responses(business_id,title,body,created_at) values(?,?,?,?)',
);
for (const [title, body] of canned) insertCanned.run(businessId, title, body, slot(-10, 9));

console.log(`Demo business created (id=${businessId}, phone_number_id=demo)`);
