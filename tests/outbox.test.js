process.env.DB_PATH = ':memory:';

const { test, beforeEach } = await import('node:test');
const assert = (await import('node:assert/strict')).default;
const { default: db } = await import('../src/db.js');
const { enqueue, claimDue, complete, fail, backoffMs, depth, recoverStuck, pruneOutbox } = await import('../src/outbox.js');

beforeEach(() => {
  db.exec('delete from outbox');
});

const payload = { messaging_product: 'whatsapp', to: '911', type: 'text', text: { body: 'hi' } };

test('enqueue stores a pending job due immediately', () => {
  const id = enqueue({ businessId: 1, to: '911', kind: 'reply', payload });
  const job = db.prepare('select * from outbox where id=?').get(id);
  assert.equal(job.status, 'pending');
  assert.equal(job.attempts, 0);
  assert.equal(job.kind, 'reply');
  assert.deepEqual(JSON.parse(job.payload), payload);
  assert.ok(job.next_attempt_at <= Date.now() + 5);
});

test('claimDue is atomic: a job is only claimed once', () => {
  enqueue({ businessId: 1, to: '911', payload });
  const first = claimDue(10);
  assert.equal(first.length, 1);
  assert.equal(first[0].status, 'sending');
  assert.equal(first[0].attempts, 1);
  const second = claimDue(10);
  assert.equal(second.length, 0);
});

test('claimDue respects next_attempt_at', () => {
  enqueue({ businessId: 1, to: '911', payload, delayMs: 60_000 });
  assert.equal(claimDue(10).length, 0);
  assert.equal(claimDue(10, Date.now() + 120_000).length, 1);
});

test('backoff grows exponentially and is capped', () => {
  assert.equal(backoffMs(1), 5000);
  assert.equal(backoffMs(2), 10000);
  assert.equal(backoffMs(3), 20000);
  assert.equal(backoffMs(50), 3600_000);
});

test('fail retries with a future next_attempt_at, then can go dead', () => {
  const id = enqueue({ businessId: 1, to: '911', payload });
  const [job] = claimDue(10);
  fail(job.id, { dead: false, error: 'boom', nextAttemptAt: Date.now() + 30_000 });
  let row = db.prepare('select * from outbox where id=?').get(id);
  assert.equal(row.status, 'pending');
  assert.equal(row.last_error, 'boom');
  assert.ok(row.next_attempt_at > Date.now());

  fail(job.id, { dead: true, error: 'fatal' });
  row = db.prepare('select * from outbox where id=?').get(id);
  assert.equal(row.status, 'dead');
});

test('complete marks the job sent', () => {
  const id = enqueue({ businessId: 1, to: '911', payload });
  claimDue(10);
  complete(id, { wamid: 'wamid.1' });
  const row = db.prepare('select * from outbox where id=?').get(id);
  assert.equal(row.status, 'sent');
  assert.ok(row.sent_at);
});

test('a late failure cannot resurrect a job that already sent', () => {
  const id = enqueue({ businessId: 1, to: '911', payload });
  claimDue(10);
  complete(id, { wamid: 'wamid.1' });

  fail(id, { dead: false, error: 'late error', nextAttemptAt: Date.now() + 10_000 });
  const row = db.prepare('select * from outbox where id=?').get(id);
  assert.equal(row.status, 'sent', 'sent jobs must never be re-queued');
  assert.equal(claimDue(10, Date.now() + 60_000).length, 0);
});

test('recoverStuck makes in-flight jobs claimable again', () => {
  enqueue({ businessId: 1, to: '911', payload });
  claimDue(10);
  assert.equal(recoverStuck(), 1);
  assert.equal(claimDue(10).length, 1);
});

test('depth summarises by status', () => {
  enqueue({ businessId: 1, to: '911', payload });
  enqueue({ businessId: 1, to: '912', payload });
  assert.equal(depth().pending, 2);
});

test('pruneOutbox removes only old finished jobs', () => {
  const old = enqueue({ businessId: 1, to: '911', payload });
  db.prepare("update outbox set status='sent', sent_at=? where id=?").run(Date.now() - 40 * 24 * 3600_000, old);
  const fresh = enqueue({ businessId: 1, to: '912', payload });
  db.prepare("update outbox set status='sent', sent_at=? where id=?").run(Date.now(), fresh);
  assert.equal(pruneOutbox(), 1);
  assert.equal(db.prepare('select count(*) c from outbox').get().c, 1);
});
