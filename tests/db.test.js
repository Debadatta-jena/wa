// The database, not the request handler, is the last line of defence against a
// double booking. These tests pin that invariant.
process.env.DB_PATH = ':memory:';

const { test } = await import('node:test');
const assert = (await import('node:assert/strict')).default;
const { default: db } = await import('../src/db.js');

const insert = (status, start, resource = 1) =>
  db
    .prepare(
      `insert into bookings(business_id,customer,service,start_ts,end_ts,resource_id,status)
       values(1,'919000000000','Haircut',?,?,?,?)`,
    )
    .run(start, start + 30 * 60_000, resource, status);

test('the same resource cannot be confirmed twice for the same start', () => {
  insert('confirmed', 1_000_000);
  assert.throws(() => insert('confirmed', 1_000_000), /UNIQUE|constraint/i);
});

test('a cancelled booking does not block the slot', () => {
  insert('cancelled', 2_000_000);
  assert.doesNotThrow(() => insert('confirmed', 2_000_000));
});

test('two resources can serve the same time', () => {
  insert('confirmed', 3_000_000, 1);
  assert.doesNotThrow(() => insert('confirmed', 3_000_000, 2));
});

test('bookings without a resource are not constrained', () => {
  const row = db
    .prepare(
      `insert into bookings(business_id,customer,service,start_ts,end_ts,resource_id,status)
       values(1,'919000000001','Haircut',?,?,null,'confirmed')`,
    )
    .run(4_000_000, 4_000_000 + 30 * 60_000);
  assert.ok(row.changes === 1);
});

test('the unique index exists on a migrated database', () => {
  const names = db
    .prepare("select name from sqlite_master where type='index' and tbl_name='bookings'")
    .all()
    .map((row) => row.name);
  assert.ok(names.includes('idx_bookings_slot_unique'), `missing index in ${names.join(', ')}`);
});

test('tests run with synchronous=NORMAL, production with FULL', () => {
  // 1 = NORMAL, 2 = FULL (SQLite pragma encoding). Production durability is
  // selected by db.js from NODE_ENV; this guards the local default.
  assert.equal(db.pragma('synchronous', { simple: true }), 1);
});
