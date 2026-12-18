// Demo seed is a development/onboarding tool. Never let it create a demo tenant
// in a production database by accident.
if (process.env.NODE_ENV === 'production' && process.env.ALLOW_DEMO_SEED !== 'true') {
  console.error('Refusing to seed demo data in production (set ALLOW_DEMO_SEED=true only for an intentional demo environment).');
  process.exit(1);
}

const { default: db } = await import('./db-async.js');
const { uniqueSlug } = await import('./slug.js');

// Idempotent demo tenant for /simulate and local testing: remove the old demo
// data first so re-seeding leaves no orphaned bookings/messages behind.
const existing = await db.prepare('select id from businesses where phone_number_id=?').get('demo');
// Re-seeding recreates the tenant with a new id, so keep the people who belong
// to it (otherwise the demo owner is locked out after every seed).
const previousMembers = existing
  ? await db.prepare('select user_id, role, created_at from memberships where business_id=?').all(existing.id)
  : [];
if (existing) {
  await db.prepare('delete from bookings where business_id=?').run(existing.id);
  await db.prepare('delete from sessions where business_id=?').run(existing.id);
  await db.prepare('delete from messages where business_id=?').run(existing.id);
  await db.prepare('delete from outbox where business_id=?').run(existing.id);
  await db.prepare(
    'delete from broadcast_recipients where broadcast_id in (select id from broadcasts where business_id=?)',
  ).run(existing.id);
  await db.prepare('delete from broadcasts where business_id=?').run(existing.id);
  await db.prepare('delete from contacts where business_id=?').run(existing.id);
  await db.prepare('delete from conversation_state where business_id=?').run(existing.id);
  await db.prepare('delete from conversation_notes where business_id=?').run(existing.id);
  await db.prepare('delete from canned_responses where business_id=?').run(existing.id);
  await db.prepare('delete from message_templates where business_id=?').run(existing.id);
  await db.prepare('delete from message_costs where business_id=?').run(existing.id);
await db.prepare('delete from billing_events where business_id=?').run(existing.id);
  await db.prepare('delete from knowledge_entries where business_id=?').run(existing.id);
  await db.prepare('delete from bot_flows where business_id=?').run(existing.id);
  await db.prepare('delete from contact_tags where business_id=?').run(existing.id);
  await db.prepare('delete from waitlist where business_id=?').run(existing.id);
  await db.prepare('delete from holidays where business_id=?').run(existing.id);
  await db.prepare('delete from hours where business_id=?').run(existing.id);
  await db.prepare('delete from resources where business_id=?').run(existing.id);
  await db.prepare('delete from invitations where business_id=?').run(existing.id);
  await db.prepare('delete from memberships where business_id=?').run(existing.id);
  await db.prepare('delete from audit_log where business_id=?').run(existing.id);
  await db.prepare('delete from businesses where id=?').run(existing.id);
}

const result = await db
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
    await uniqueSlug(db, 'Glow Studio'),
    Date.now(),
    'free',
    null,
  );

// Two staff, business-wide 09:00-18:00 Monday-Saturday, closed Monday next week.
const businessId = Number(result.lastInsertRowid);
const insertMember = await db.prepare(
  'insert into memberships(user_id,business_id,role,created_at) values(?,?,?,?) on conflict (user_id, business_id) do nothing',
);
for (const member of previousMembers) {
  await insertMember.run(member.user_id, businessId, member.role, member.created_at);
}
await db.prepare('insert into resources(business_id,name,active,created_at) values(?,?,1,?)').run(
  businessId,
  'Priya',
  Date.now(),
);
await db.prepare('insert into resources(business_id,name,active,created_at) values(?,?,1,?)').run(
  businessId,
  'Sam',
  Date.now(),
);
const insertHours = await db.prepare('insert into hours(business_id,resource_id,weekday,opens,closes) values(?,?,?,?,?)');
for (const weekday of [1, 2, 3, 4, 5, 6]) {
  await insertHours.run(businessId, null, weekday, 540, 1080);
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
const insertContact = await db.prepare(
  'insert into contacts(business_id,phone,name,opted_out,last_inbound_at,created_at) values(?,?,?,?,?,?)',
);
const insertTag = await db.prepare(
  'insert into contact_tags(business_id,phone,tag,created_at) values(?,?,?,?)',
);
for (const [index, contact] of contacts.entries()) {
  const createdAt = slot(-(18 - index * 3), 11);
  await insertContact.run(businessId, contact.phone, contact.name, 0, slot(-(index % 4), 10 + index), createdAt);
  for (const tag of contact.tags) await insertTag.run(businessId, contact.phone, tag, createdAt);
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
const insertBooking = await db.prepare(
  `insert into bookings(business_id,customer,service,start_ts,end_ts,status,price_cents,resource_id,buffer_minutes)
   values(?,?,?,?,?,?,?,?,0)`,
);
for (const [index, booking] of bookings.entries()) {
  const start = slot(booking.offset, booking.hour);
  const minutes = services[booking.service].minutes;
  const phone = contacts.find((contact) => contact.name === booking.customer)?.phone ?? '919800000000';
  await insertBooking.run(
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

const insertMessage = await db.prepare(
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
    await insertMessage.run(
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
const campaign = await db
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
const insertRecipient = await db.prepare(
  'insert into broadcast_recipients(broadcast_id,business_id,phone,status,error,created_at) values(?,?,?,?,?,?)',
);
for (const [index, phone] of ['919800000001', '919800000002', '919800000003', '919800000004'].entries()) {
  await insertRecipient.run(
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
const insertCanned = await db.prepare(
  'insert into canned_responses(business_id,title,body,created_at) values(?,?,?,?)',
);
for (const [title, body] of canned) await insertCanned.run(businessId, title, body, slot(-10, 9));

// Template studio examples: one approved campaign template and one draft.
const seededTemplates = [
  {
    name: 'weekend_offer',
    language: 'en_US',
    category: 'MARKETING',
    header_text: 'Glow Studio',
    body_text: 'Hi {{1}}, enjoy {{2}} on us this weekend! Reply BOOK to reserve your slot.',
    footer_text: 'Reply STOP to opt out',
    buttons: [{ type: 'QUICK_REPLY', text: 'Book now' }],
    examples: ['Asha', '20% off'],
    status: 'approved',
    meta_template_id: 'seeded_weekend_offer',
  },
  {
    name: 'festive_offer',
    language: 'en_US',
    category: 'MARKETING',
    header_text: null,
    body_text: 'Hi {{1}}, our festive packages are open for booking in {{2}}. Want to see times?',
    footer_text: null,
    buttons: [{ type: 'QUICK_REPLY', text: 'Show times' }],
    examples: ['Asha', 'Pune'],
    status: 'draft',
    meta_template_id: null,
  },
];
const insertTemplateRow = await db.prepare(
  `insert into message_templates(business_id,name,language,category,header_text,body_text,footer_text,buttons,examples,param_count,status,meta_template_id,submitted_at,created_at,updated_at)
   values(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
);
for (const template of seededTemplates) {
  await insertTemplateRow.run(
    businessId,
    template.name,
    template.language,
    template.category,
    template.header_text,
    template.body_text,
    template.footer_text,
    JSON.stringify(template.buttons),
    JSON.stringify(template.examples),
    template.examples.length,
    template.status,
    template.meta_template_id,
    template.status === 'draft' ? null : slot(-6, 12),
    slot(-7, 12),
    slot(-6, 12),
  );
}

// RAG knowledge base: confident answers without an LLM; everything else hands off.
const knowledge = [
  ['What are your opening hours?', 'We are open Monday to Saturday, 9:00-18:00.', 'hours, open, timing, closed'],
  ['Where are you located?', 'We are at 12 Main Street, first floor. Free parking is behind the building.', 'location, address, where, parking, directions'],
  ['What services do you offer?', 'We offer haircuts (20 USD), facials (35 USD) and massages (50 USD).', 'services, treatments, menu, price list'],
  ['Can I cancel or reschedule?', 'Yes - reply "cancel" or "reschedule" any time up to 2 hours before your appointment.', 'cancel, reschedule, refund, policy'],
];
const insertKnowledge = await db.prepare(
  'insert into knowledge_entries(business_id,question,answer,keywords,created_at,updated_at) values(?,?,?,?,?,?)',
);
for (const [question, answer, keywords] of knowledge) {
  await insertKnowledge.run(businessId, question, answer, JSON.stringify(keywords.split(', ')), slot(-8, 10), slot(-8, 10));
}

// Keyword flows: deterministic auto-replies with tappable options.
const flows = [
  {
    name: 'First visit',
    keywords: ['first visit', 'new customer', 'new here'],
    steps: [
      { body: 'Welcome to Glow Studio! Here is what to expect on your first visit.' },
      { body: 'Arrive 5 minutes early, tell reception your name, and your stylist will take it from there.', buttons: ['Book now', 'Opening hours'] },
    ],
  },
  {
    name: 'Gift cards',
    keywords: ['gift card', 'voucher'],
    steps: [{ body: 'We offer gift cards in any amount. Reply with the recipient name and amount to arrange one.' }],
  },
];
const insertFlow = await db.prepare(
  'insert into bot_flows(business_id,name,keywords,steps,active,created_at,updated_at) values(?,?,?,?,1,?,?)',
);
for (const flow of flows) {
  await insertFlow.run(businessId, flow.name, JSON.stringify(flow.keywords), JSON.stringify(flow.steps), slot(-8, 10), slot(-8, 10));
}

console.log(`Demo business created (id=${businessId}, phone_number_id=demo)`);
