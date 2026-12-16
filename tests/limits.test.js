import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createLoadShed } from '../src/limits.js';

function fakeReq(path = '/admin/businesses') {
  return { path };
}

function fakeRes() {
  const res = new EventEmitter();
  res.statusCode = 200;
  res.headers = {};
  res.body = null;
  res.setHeader = (key, value) => {
    res.headers[key.toLowerCase()] = value;
  };
  res.status = (code) => {
    res.statusCode = code;
    return res;
  };
  res.json = (payload) => {
    res.body = payload;
    return res;
  };
  return res;
}

test('requests over the limit are rejected with Retry-After', () => {
  const shed = createLoadShed({ limit: 2 });
  const inFlight = [fakeRes(), fakeRes()];
  for (const res of inFlight) assert.equal(shed(fakeReq(), res, () => {}), undefined);

  const rejected = fakeRes();
  let called = false;
  shed(fakeReq(), rejected, () => {
    called = true;
  });

  assert.equal(called, false, 'next() must not run when shedding');
  assert.equal(rejected.statusCode, 503);
  assert.equal(rejected.headers['retry-after'], '1');
  assert.equal(rejected.headers['cache-control'], 'no-store');
  assert.equal(shed.inflight, 2);
});

test('finishing a response frees capacity', () => {
  const shed = createLoadShed({ limit: 1 });
  const first = fakeRes();
  shed(fakeReq(), first, () => {});
  assert.equal(shed.inflight, 1);

  const blocked = fakeRes();
  shed(fakeReq(), blocked, () => {});
  assert.equal(blocked.statusCode, 503);

  first.emit('finish');
  assert.equal(shed.inflight, 0);

  const second = fakeRes();
  let called = false;
  shed(fakeReq(), second, () => {
    called = true;
  });
  assert.equal(called, true);
  assert.equal(shed.inflight, 1);
});

test('a closed connection releases the slot exactly once', () => {
  const shed = createLoadShed({ limit: 1 });
  const res = fakeRes();
  shed(fakeReq(), res, () => {});
  res.emit('close');
  res.emit('finish');
  assert.equal(shed.inflight, 0);
});

test('health and metrics bypass shedding', () => {
  const shed = createLoadShed({
    limit: 1,
    skip: (req) => req.path === '/healthz' || req.path === '/metrics',
  });
  const occupied = fakeRes();
  shed(fakeReq('/webhook'), occupied, () => {});
  assert.equal(shed.inflight, 1);

  for (const path of ['/healthz', '/metrics']) {
    const res = fakeRes();
    let called = false;
    shed(fakeReq(path), res, () => {
      called = true;
    });
    assert.equal(called, true, `${path} must stay reachable`);
    assert.equal(res.statusCode, 200);
  }

  const busy = fakeRes();
  shed(fakeReq('/webhook'), busy, () => {});
  assert.equal(busy.statusCode, 503);
});

test('invalid limits fall back to the default instead of shedding everything', () => {
  assert.equal(createLoadShed({ limit: -5 }).limit, 400);
  assert.equal(createLoadShed({ limit: 0 }).limit, 400);
  assert.equal(createLoadShed({}).limit, 400);
});
