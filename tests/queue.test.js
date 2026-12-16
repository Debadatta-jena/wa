import { test } from 'node:test';
import assert from 'node:assert/strict';
import { serial, pendingKeys } from '../src/queue.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('tasks on the same key run strictly in order', async () => {
  const order = [];
  const p = Promise.all([
    serial('k', async () => { await sleep(30); order.push(1); }),
    serial('k', async () => { order.push(2); }),
    serial('k', async () => { order.push(3); }),
  ]);
  await p;
  assert.deepEqual(order, [1, 2, 3]);
});

test('a failing task does not stall the queue', async () => {
  const order = [];
  const failed = serial('k2', async () => { throw new Error('boom'); }).catch(() => order.push('failed'));
  await serial('k2', async () => { order.push('after'); });
  await failed;
  assert.deepEqual(order, ['failed', 'after']);
});

test('different keys run in parallel', async () => {
  const start = Date.now();
  await Promise.all([
    serial('a', () => sleep(60)),
    serial('b', () => sleep(60)),
  ]);
  assert.ok(Date.now() - start < 200, 'expected parallel execution');
});

test('keys are cleaned up after settling', async () => {
  await serial('cleanup', async () => {});
  await sleep(0);
  assert.equal(pendingKeys(), 0);
});
