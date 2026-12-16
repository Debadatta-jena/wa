// Pure helpers only: no DB, no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chunkText, normalizePhone } from '../src/whatsapp.js';

test('normalizePhone strips +, spaces and dashes', () => {
  assert.equal(normalizePhone('+91 98765-43210'), '919876543210');
  assert.equal(normalizePhone(undefined), '');
});

test('chunkText returns the original text when it fits', () => {
  assert.deepEqual(chunkText('hello'), ['hello']);
});

test('chunkText splits long text under the limit', () => {
  const long = Array.from({ length: 500 }, (_, i) => `line ${i} ${'x'.repeat(20)}`).join('\n');
  const parts = chunkText(long, 1000);
  assert.ok(parts.length > 1);
  for (const part of parts) assert.ok(part.length <= 1000, `part too long: ${part.length}`);
  assert.equal(parts.join('\n').replace(/\s+/g, ' '), long.replace(/\s+/g, ' '));
});

test('chunkText hard-cuts a single long word', () => {
  const parts = chunkText('a'.repeat(2500), 1000);
  assert.equal(parts.length, 3);
  assert.equal(parts.join('').length, 2500);
});
