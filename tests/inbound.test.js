// Inbound webhook helpers: no DB, no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeUnsupported, extractInboundText, localStamp, statusUpdate } from '../src/inbound.js';

test('plain text, button replies and interactive replies become text', () => {
  assert.equal(extractInboundText({ type: 'text', text: { body: 'hello' } }), 'hello');
  assert.equal(extractInboundText({ type: 'button', button: { text: 'Yes' } }), 'Yes');
  assert.equal(
    extractInboundText({ type: 'interactive', interactive: { button_reply: { id: 'svc:Haircut', title: 'Haircut' } } }),
    'Haircut',
  );
  assert.equal(
    extractInboundText({ type: 'interactive', interactive: { list_reply: { id: 'svc:Massage', title: 'Massage' } } }),
    'Massage',
  );
});

test('a time button id is rendered in the business timezone', () => {
  const ts = 1_797_654_600_000;
  const text = extractInboundText(
    { type: 'interactive', interactive: { button_reply: { id: `time:${ts}`, title: '10:00' } } },
    'Asia/Kolkata',
  );
  assert.equal(text, localStamp(ts, 'Asia/Kolkata'));
  assert.match(text, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
});

test('unknown interactive ids fall back to the visible title', () => {
  assert.equal(
    extractInboundText({ type: 'interactive', interactive: { button_reply: { id: 'x:1', title: 'Open' } } }),
    'Open',
  );
});

test('unsupported message types return null and a readable placeholder', () => {
  assert.equal(extractInboundText({ type: 'image', image: { id: 'media-1' } }), null);
  assert.equal(describeUnsupported({ type: 'image', image: { caption: 'my hair' } }), '[image] my hair');
  assert.equal(describeUnsupported({ type: 'audio', audio: { id: 'a' } }), '[voice message]');
  assert.equal(describeUnsupported({ type: 'document', document: { filename: 'report.pdf' } }), '[document] report.pdf');
  assert.equal(describeUnsupported({ type: 'sticker' }), '[sticker]');
});

test('delivery receipts map to a status row', () => {
  assert.deepEqual(statusUpdate({ id: 'wamid.1', status: 'delivered' }), {
    wamid: 'wamid.1',
    status: 'delivered',
    errorCode: null,
  });
  assert.equal(statusUpdate({ id: 'wamid.2', status: 'failed', errors: [{ code: 131047 }] }).errorCode, 131047);
  assert.equal(statusUpdate({}), null);
});
