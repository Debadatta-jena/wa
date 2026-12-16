// Pure payload/inbound tests: no DB, no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { textPayload, templatePayload, interactivePayload, normalizePhone } from '../src/whatsapp.js';
import { extractInboundText, localStamp, statusUpdate } from '../src/inbound.js';

test('textPayload normalises the recipient', () => {
  const payload = textPayload('+91 98765 43210', 'hello');
  assert.equal(payload.to, '919876543210');
  assert.equal(payload.type, 'text');
  assert.equal(payload.text.body, 'hello');
});

test('templatePayload includes positional body parameters', () => {
  const payload = templatePayload('911', 'appointment_reminder', 'en_US', ['Haircut', 'Glow Studio', 'Fri 15:00']);
  assert.equal(payload.type, 'template');
  assert.equal(payload.template.name, 'appointment_reminder');
  assert.equal(payload.template.language.code, 'en_US');
  assert.equal(payload.template.components[0].parameters.length, 3);
  assert.equal(payload.template.components[0].parameters[0].text, 'Haircut');
});

test('templatePayload omits components when there are no params', () => {
  assert.equal(templatePayload('911', 'hello_world').template.components, undefined);
});

test('interactivePayload uses buttons for up to 3 options', () => {
  const payload = interactivePayload('911', {
    body: 'Pick one',
    quickReplies: [{ id: 'svc:Haircut', title: 'Haircut' }, { id: 'svc:Facial', title: 'Facial' }],
  });
  assert.equal(payload.type, 'interactive');
  assert.equal(payload.interactive.type, 'button');
  assert.equal(payload.interactive.action.buttons.length, 2);
  assert.equal(payload.interactive.action.buttons[0].reply.id, 'svc:Haircut');
});

test('interactivePayload uses a list for 4-10 options', () => {
  const options = Array.from({ length: 6 }, (_, i) => ({ id: `time:${i}`, title: `Slot ${i}` }));
  const payload = interactivePayload('911', { body: 'Pick a time', quickReplies: options });
  assert.equal(payload.interactive.type, 'list');
  assert.equal(payload.interactive.action.sections[0].rows.length, 6);
});

test('interactivePayload caps lists at 10 rows and truncates titles', () => {
  const options = Array.from({ length: 15 }, (_, i) => ({ id: String(i), title: 'x'.repeat(50) }));
  const payload = interactivePayload('911', { body: 'Pick', quickReplies: options });
  const rows = payload.interactive.action.sections[0].rows;
  assert.equal(rows.length, 10);
  assert.equal(rows[0].title.length, 24);
});

test('interactivePayload truncates button titles to 20 chars', () => {
  const payload = interactivePayload('911', { body: 'Pick', quickReplies: [{ title: 'y'.repeat(40) }] });
  assert.equal(payload.interactive.action.buttons[0].reply.title.length, 20);
});

test('interactivePayload falls back to text for a too-long body or no options', () => {
  assert.equal(interactivePayload('911', { body: 'z'.repeat(2000), quickReplies: [{ title: 'a' }] }).type, 'text');
  assert.equal(interactivePayload('911', { body: 'hi', quickReplies: [] }).type, 'text');
});

test('extractInboundText handles text, template buttons and interactive replies', () => {
  assert.equal(extractInboundText({ type: 'text', text: { body: 'hello' } }), 'hello');
  assert.equal(extractInboundText({ type: 'button', button: { text: 'Yes' } }), 'Yes');
  assert.equal(
    extractInboundText({ type: 'interactive', interactive: { button_reply: { id: 'svc:Facial', title: 'Facial' } } }),
    'Facial',
  );

  const ts = new Date(2030, 0, 2, 15, 30).getTime();
  const asText = extractInboundText({
    type: 'interactive',
    interactive: { list_reply: { id: `time:${ts}`, title: 'Wed 15:30' } },
  });
  assert.equal(asText, '2030-01-02 15:30');
});

test('extractInboundText falls back to the title for unknown ids', () => {
  assert.equal(
    extractInboundText({ type: 'interactive', interactive: { list_reply: { id: 'other', title: 'Something' } } }),
    'Something',
  );
  assert.equal(extractInboundText({ type: 'image' }), null);
});

test('localStamp produces a chrono-parseable string', () => {
  assert.match(localStamp(Date.now()), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
});

test('statusUpdate normalises receipts', () => {
  assert.deepEqual(statusUpdate({ id: 'wamid.1', status: 'read' }), { wamid: 'wamid.1', status: 'read', errorCode: null });
  assert.deepEqual(statusUpdate({ id: 'wamid.2', status: 'failed', errors: [{ code: 131047 }] }), {
    wamid: 'wamid.2',
    status: 'failed',
    errorCode: 131047,
  });
  assert.equal(statusUpdate({}), null);
});

test('normalizePhone is idempotent', () => {
  assert.equal(normalizePhone(normalizePhone('+1 (555) 010-9999')), '15550109999');
});
