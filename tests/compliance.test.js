process.env.DB_PATH = ':memory:';

const { test, beforeEach } = await import('node:test');
const assert = (await import('node:assert/strict')).default;
const { default: db } = await import('../src/db-async.js');
const { classifyOptOut, touchContact, getContact, setOptOut, windowOpen, WINDOW_MS, pauseAutomation, resumeAutomation, automationPaused, HUMAN_PAUSE_MINUTES } = await import('../src/contacts.js');

beforeEach(async () => {
  await db.exec('delete from contacts');
});

test('opt-out keywords are recognised exactly', async () => {
  for (const word of ['stop', 'STOP', 'unsubscribe', 'opt out', 'opt-out', 'remove me', 'band karo']) {
    assert.equal(classifyOptOut(word), 'out', word);
  }
});

test('trailing punctuation does not hide an opt-out keyword', async () => {
  for (const word of ['STOP.', 'stop!', 'unsubscribe,', 'opt out...', 'remove me?']) {
    assert.equal(classifyOptOut(word), 'out', word);
  }
  for (const word of ['START.', 'start!', 'opt in...']) {
    assert.equal(classifyOptOut(word), 'in', word);
  }
});

test('opt-in keywords are recognised', async () => {
  for (const word of ['start', 'START', 'unstop', 'subscribe', 'opt in']) {
    assert.equal(classifyOptOut(word), 'in', word);
  }
});

test('normal sentences containing "stop" are not opt-outs', async () => {
  assert.equal(classifyOptOut('stop by later'), null);
  assert.equal(classifyOptOut('can you stop the reminder?'), null);
  assert.equal(classifyOptOut(''), null);
});

test('touchContact creates then refreshes a contact', async () => {
  const first = await touchContact(1, '911', 'Ali');
  assert.equal(first.name, 'Ali');
  assert.ok(first.last_inbound_at > 0);

  await db.prepare('update contacts set last_inbound_at=? where id=?').run(1, first.id);
  const second = await touchContact(1, '911', null);
  assert.equal(second.id, first.id);
  assert.ok(second.last_inbound_at > 1);
  assert.equal(second.name, 'Ali', 'existing name must be kept');
});

test('setOptOut toggles the flag and survives a missing contact', async () => {
  await setOptOut(1, '922', true);
  assert.equal((await getContact(1, '922')).opted_out, 1);
  await setOptOut(1, '922', false);
  assert.equal((await getContact(1, '922')).opted_out, 0);
});

test('the 24h window opens on inbound and closes after 24h', async () => {
  const contact = await touchContact(1, '933');
  assert.equal(windowOpen(contact), true);
  assert.equal(windowOpen(contact, Date.now() + WINDOW_MS + 1000), false);
  assert.equal(windowOpen(null), false);
});

test('a staff reply pauses bot automation until it expires or is resumed', async () => {
  const contact = await touchContact(1, '944');
  assert.equal(automationPaused(contact), false);

  const paused = await pauseAutomation(1, '944');
  assert.equal(automationPaused(paused), true);
  assert.ok(paused.automation_paused_until > Date.now());
  assert.ok(paused.automation_paused_until <= Date.now() + HUMAN_PAUSE_MINUTES * 60000 + 1000);

  // an expiry in the past means the bot is live again
  await db.prepare('update contacts set automation_paused_until=? where business_id=? and phone=?').run(
    Date.now() - 1000,
    1,
    '944',
  );
  assert.equal(automationPaused(await getContact(1, '944')), false);

  await pauseAutomation(1, '944', 5);
  assert.equal((await resumeAutomation(1, '944')).automation_paused_until, null);
  assert.equal(automationPaused(await getContact(1, '944')), false);
});

test('pauseAutomation creates a contact that does not exist yet', async () => {
  const paused = await pauseAutomation(1, '955');
  assert.equal(paused.phone, '955');
  assert.equal(automationPaused(paused), true);
});
