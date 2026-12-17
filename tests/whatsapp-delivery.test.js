// Production delivery safety: a missing token must never look like a send.
process.env.NODE_ENV = 'production';
delete process.env.WA_TOKEN;

import { test } from 'node:test';
import assert from 'node:assert/strict';

// Loaded after the environment is set: config.js freezes NODE_ENV at import.
const { deliver, textPayload } = await import('../src/whatsapp.js');

test('the demo number is refused in production instead of pretending to send', async () => {
  const result = await deliver({ phoneNumberId: 'demo', token: '', payload: textPayload('919000000001', 'hi') });
  assert.equal(result.ok, false);
  assert.equal(result.retryable, false);
  assert.match(result.error, /demo phone_number_id is disabled in production/);
});

test('in production a missing token fails the job instead of pretending to send', async () => {
  const result = await deliver({
    phoneNumberId: '1234567890',
    token: '',
    payload: textPayload('919000000001', 'hi'),
  });
  assert.equal(result.ok, false);
  assert.equal(result.retryable, false);
  assert.match(result.error, /no WhatsApp access token/);
});
