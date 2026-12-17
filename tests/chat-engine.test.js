// Conversation engine behind the customer web chat. The engine is pure, so the
// whole booking flow can be exercised without a browser or a database.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  availableSlots,
  clockLabel,
  confirmationMessages,
  daysLabel,
  formatMoney,
  greeting,
  matchService,
  nextOpenDay,
  parseDateInput,
  parseName,
  parsePhone,
  parseTimeInput,
  resolveMinutes,
  respond,
  wallClock,
} from '../dashboard/src/lib/chat-engine.ts';

const profile = {
  name: 'Glow Studio',
  currency: 'USD',
  services: [
    { name: 'Haircut', minutes: 30, price_cents: 2000, aliases: ['hair cut', 'trim', 'fade'] },
    { name: 'Facial', minutes: 60, price_cents: 3500, aliases: ['face'] },
    { name: 'Massage', minutes: 60, price_cents: 5000 },
  ],
  open_hour: 9,
  close_hour: 18,
  slot_minutes: 30,
  days: [1, 2, 3, 4, 5, 6],
  timezone: 'Asia/Kolkata',
  info: 'Salon and wellness studio at 12 Main Street.',
};

// Monday 14 Dec 2026, 10:00 in Asia/Kolkata (UTC+5:30).
const now = Date.UTC(2026, 11, 14, 4, 30);
const wall = wallClock(now, profile.timezone);
const idle = { step: 'idle' };

test('greeting names the business and offers what it can do', () => {
  const [message] = greeting(profile);
  assert.match(message, /Glow Studio/);
  assert.match(message, /bookings/);
  assert.match(message, /opening hours/);
  assert.match(message, /prices/);
});

test('money and clock labels are customer friendly', () => {
  assert.equal(formatMoney(2000, 'USD'), '$20');
  assert.equal(formatMoney(3550, 'USD'), '$35.50');
  assert.equal(formatMoney(undefined, 'USD'), '');
  assert.equal(clockLabel(570), '9:30 AM');
  assert.equal(clockLabel(720), '12:00 PM');
  assert.equal(clockLabel(1080), '6:00 PM');
});

test('days are compressed into readable ranges', () => {
  assert.equal(daysLabel([1, 2, 3, 4, 5, 6]), 'Mon–Sat');
  assert.equal(daysLabel([1, 2, 3, 4, 5]), 'Mon–Fri');
  assert.equal(daysLabel([0, 1, 2, 3, 4, 5, 6]), 'every day');
  assert.equal(daysLabel([0]), 'Sun');
});

test('dates are understood relative to the business timezone', () => {
  assert.deepEqual(parseDateInput('tomorrow', wall), { date: '2026-12-15' });
  assert.deepEqual(parseDateInput('today', wall), { date: '2026-12-14' });
  assert.deepEqual(parseDateInput('friday', wall), { date: '2026-12-18' });
  assert.deepEqual(parseDateInput('24 Dec', wall), { date: '2026-12-24' });
  assert.deepEqual(parseDateInput('24/12', wall), { date: '2026-12-24' });
  assert.deepEqual(parseDateInput('2026-12-30', wall), { date: '2026-12-30' });
  assert.deepEqual(parseDateInput('01/01', wall), { date: '2027-01-01' });
  assert.deepEqual(parseDateInput('2026-01-01', wall), { error: 'past' });
  assert.equal(parseDateInput('sometime soon', wall), null);
});

test('times accept chat shorthand and 24-hour input', () => {
  assert.deepEqual(parseTimeInput('10:30'), { hour: 10, minute: 30, meridiem: null });
  assert.deepEqual(parseTimeInput('3pm'), { hour: 3, minute: 0, meridiem: 'pm' });
  assert.deepEqual(parseTimeInput('10.30'), { hour: 10, minute: 30, meridiem: null });
  assert.deepEqual(parseTimeInput('15:30'), { hour: 15, minute: 30, meridiem: null });
  assert.equal(parseTimeInput('24/12'), null);
  assert.equal(parseTimeInput('no idea'), null);

  assert.equal(resolveMinutes({ hour: 3, minute: 0, meridiem: null }, profile), 15 * 60);
  assert.equal(resolveMinutes({ hour: 10, minute: 0, meridiem: null }, profile), 10 * 60);
  assert.equal(resolveMinutes({ hour: 12, minute: 0, meridiem: null }, profile), 12 * 60);
});

test('services match by number, name and alias', () => {
  assert.equal(matchService(profile, '1')?.name, 'Haircut');
  assert.equal(matchService(profile, 'two')?.name, 'Facial');
  assert.equal(matchService(profile, 'a fade please')?.name, 'Haircut');
  assert.equal(matchService(profile, 'facial')?.name, 'Facial');
  assert.equal(matchService(profile, 'deep tissue')?.name ?? null, null);
  assert.equal(matchService(profile, 'something else'), null);
});

test('names are cleaned but junk is rejected', () => {
  assert.equal(parseName('my name is Asha'), 'Asha');
  assert.equal(parseName("I'm Sam"), 'Sam');
  assert.equal(parseName('Asha  Rao'), 'Asha Rao');
  assert.equal(parseName('10:30'), null);
  assert.equal(parseName('a'.repeat(50)), null);
});

test('phone numbers are reduced to digits and range-checked', () => {
  assert.equal(parsePhone('+91 98765 43210'), '919876543210');
  assert.equal(parsePhone('(020) 7946 0958'), '02079460958');
  assert.equal(parsePhone('123'), null);
  assert.equal(parsePhone('+'.repeat(20)), null);
});

test('availability respects duration, opening hours and the one-hour lead time', () => {
  const slots = availableSlots(profile, '2026-12-15', now, 'Facial', 100);
  assert.equal(slots[0], 9 * 60);
  assert.equal(slots[slots.length - 1], 17 * 60, 'a 60 minute service cannot start after 5 PM');

  const today = availableSlots(profile, '2026-12-14', now, 'Haircut', 100);
  assert.ok(today.every((minutes) => minutes >= wall.minutes + 60), 'no slot inside the next hour');

  assert.deepEqual(availableSlots(profile, '2026-12-13', now, 'Haircut'), [], 'past dates are closed');
});

test('nextOpenDay skips closed days', () => {
  assert.equal(nextOpenDay(profile, '2026-12-19'), '2026-12-21', 'Saturday -> Monday');
});

test('the happy path books an appointment end to end', () => {
  let state = idle;
  let reply = respond(profile, state, 'book an appointment', now);
  state = reply.state;
  assert.equal(state.step, 'service');
  assert.match(reply.messages.join('\n'), /1\. Haircut/);
  assert.match(reply.messages.join('\n'), /\$20/);

  reply = respond(profile, state, '1', now);
  state = reply.state;
  assert.equal(state.step, 'date');
  assert.equal(state.service, 'Haircut');
  assert.match(reply.messages.join('\n'), /What day works best/);

  reply = respond(profile, state, 'tomorrow', now);
  state = reply.state;
  assert.equal(state.step, 'time');
  assert.equal(state.date, '2026-12-15');
  assert.match(reply.messages.join('\n'), /9:00 AM/);

  reply = respond(profile, state, '10:30', now);
  state = reply.state;
  assert.equal(state.step, 'name');
  assert.equal(state.time, String(10 * 60 + 30));

  reply = respond(profile, state, 'Asha', now);
  state = reply.state;
  assert.equal(state.step, 'phone');
  assert.match(reply.messages.join('\n'), /mobile number/);

  reply = respond(profile, state, '+91 98765 43210', now);
  state = reply.state;
  assert.equal(state.step, 'confirm');
  assert.equal(state.phone, '919876543210');
  const summary = reply.messages.join('\n');
  assert.match(summary, /Haircut — \$20/);
  assert.match(summary, /Tue, 15 Dec at 10:30 AM/);
  assert.match(summary, /Name: Asha/);
  assert.match(summary, /Phone: 919876543210/);

  reply = respond(profile, state, 'yes', now);
  assert.equal(reply.state.step, 'booked');
  assert.deepEqual(reply.messages, [], 'nothing is shown until the booking is saved');

  const confirmation = confirmationMessages(profile, reply.state, 'GS-T1TE').join('\n');
  assert.match(confirmation, /Confirmed/);
  assert.match(confirmation, /GS-T1TE/);
  assert.match(confirmation, /See you then, Asha/);
});

test('an invalid phone number is asked again instead of accepted', () => {
  const state = { step: 'phone', service: 'Haircut', date: '2026-12-15', time: '630', name: 'Asha' };
  const reply = respond(profile, state, 'call me maybe', now);
  assert.equal(reply.state.step, 'phone');
  assert.match(reply.messages.join('\n'), /country code/);
});

test('a closed day is answered with the next open day', () => {
  let reply = respond(profile, { step: 'date', service: 'Haircut' }, 'Sunday', now);
  assert.equal(reply.state.suggested, '2026-12-21');
  assert.match(reply.messages.join('\n'), /closed on Sunday/);
  assert.match(reply.messages.join('\n'), /Mon, 21 Dec/);

  reply = respond(profile, reply.state, 'yes', now);
  assert.equal(reply.state.date, '2026-12-21');
  assert.equal(reply.state.step, 'time');
});

test('times outside opening hours or the slot grid are corrected', () => {
  const state = { step: 'time', service: 'Haircut', date: '2026-12-15' };

  let reply = respond(profile, state, '9 PM', now);
  assert.match(reply.messages.join('\n'), /open 9:00 AM/);

  reply = respond(profile, state, '10:15', now);
  assert.match(reply.messages.join('\n'), /30-minute slots/);

  reply = respond(profile, state, '10:30', now);
  assert.equal(reply.state.step, 'name');
});

test('a date can be changed while picking a time', () => {
  const reply = respond(profile, { step: 'time', service: 'Haircut', date: '2026-12-15' }, 'friday', now);
  assert.equal(reply.state.date, '2026-12-18');
  assert.equal(reply.state.step, 'time');
});

test('change requests keep the booking context', () => {
  const booked = {
    step: 'change',
    service: 'Haircut',
    date: '2026-12-15',
    time: String(10 * 60 + 30),
    name: 'Asha',
  };
  let reply = respond(profile, booked, 'the time', now);
  assert.equal(reply.state.step, 'time');
  assert.match(reply.messages.join('\n'), /open times on Tue, 15 Dec/);

  reply = respond(profile, { ...booked, step: 'confirm' }, 'no', now);
  assert.equal(reply.state.step, 'change');

  reply = respond(profile, { ...booked, step: 'idle' }, 'change the date', now);
  assert.equal(reply.state.step, 'date');
  assert.equal(reply.state.time, undefined);
});

test('a new time after a clash reuses the name and number already given', () => {
  const state = {
    step: 'time',
    service: 'Haircut',
    date: '2026-12-15',
    name: 'Asha',
    phone: '919876543210',
  };
  const reply = respond(profile, state, '11am', now);
  assert.equal(reply.state.step, 'confirm');
  assert.equal(reply.state.time, String(11 * 60));
  const summary = reply.messages.join('\n');
  assert.match(summary, /11:00 AM/);
  assert.match(summary, /Name: Asha/);
  assert.match(summary, /Phone: 919876543210/);

  const nameOnly = respond(profile, { ...state, phone: undefined }, '11am', now);
  assert.equal(nameOnly.state.step, 'phone');
  assert.match(nameOnly.messages.join('\n'), /mobile number/);
});

test('prices, hours, location and hand-off are answered without leaving idle', () => {
  let reply = respond(profile, idle, 'how much is a facial?', now);
  assert.match(reply.messages.join('\n'), /\$35/);
  assert.match(reply.messages.join('\n'), /60 minutes/);

  reply = respond(profile, idle, 'what are your hours?', now);
  assert.match(reply.messages.join('\n'), /Mon–Sat/);
  assert.match(reply.messages.join('\n'), /9:00 AM – 6:00 PM/);

  reply = respond(profile, idle, 'where are you?', now);
  assert.match(reply.messages.join('\n'), /12 Main Street/);

  reply = respond(profile, idle, 'can I speak to a person?', now);
  assert.match(reply.messages.join('\n'), /can't transfer this chat to a person/);
});

test('reset and thanks are handled gracefully', () => {
  let reply = respond(profile, { step: 'date', service: 'Haircut' }, 'never mind', now);
  assert.equal(reply.state.step, 'idle');

  reply = respond(profile, idle, 'thanks!', now);
  assert.match(reply.messages.join('\n'), /welcome/i);
});

test('unknown input falls back to an offer instead of a dead end', () => {
  const reply = respond(profile, idle, 'asdfgh', now);
  assert.equal(reply.state.step, 'idle');
  assert.equal(reply.fallback, true);
  assert.match(reply.messages.join('\n'), /bookings, opening hours, prices and shop details/);
});

test('shop and product questions use the configured details', () => {
  let reply = respond(profile, idle, 'what is your product?', now);
  assert.match(reply.messages.join('\n'), /Haircut/);
  assert.equal(reply.state.step, 'service');

  reply = respond(profile, idle, 'tell me details about your shop', now);
  const text = reply.messages.join('\n');
  assert.match(text, /12 Main Street/);
  assert.match(text, /Haircut/);
  assert.match(text, /open/i);
});

test('contact, service details and "yes" mid-booking are understood', () => {
  // "how do I reach you" is a contact/location question.
  let reply = respond(profile, idle, 'how do i reach you', now);
  assert.match(reply.messages.join('\n'), /12 Main Street/);

  // Asking about one named service answers that service, not the shop blurb.
  reply = respond(profile, idle, 'i want to know about the facial', now);
  assert.match(reply.messages.join('\n'), /Facial takes 60 minutes and costs \$35/);

  // Mid-booking, "yes" continues the booking instead of failing to parse a date.
  reply = respond(profile, { step: 'date', service: 'Facial' }, 'yes', now);
  assert.equal(reply.state.step, 'date');
  assert.match(reply.messages.join('\n'), /what day works best/i);
});

test('a profile with no services degrades honestly instead of looping', () => {
  const empty = { ...profile, services: [], info: '' };
  assert.match(greeting(empty)[0], /opening hours/);
  assert.doesNotMatch(greeting(empty)[0], /book an appointment/);

  let reply = respond(empty, idle, 'what is your product?', now);
  assert.match(reply.messages.join('\n'), /hasn't listed services/);
  assert.match(reply.messages.join('\n'), /Mon–Sat/);

  reply = respond(empty, idle, 'book', now);
  assert.match(reply.messages.join('\n'), /can't take appointments/);
  assert.equal(reply.state.step, 'idle');
});
