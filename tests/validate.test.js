import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateBusinessInput } from '../src/validate.js';

const valid = {
  name: 'My Clinic',
  phone_number_id: '1234567890',
  info: 'We are open.',
  services: [{ name: 'Consultation', minutes: 30 }],
  open_hour: 9,
  close_hour: 17,
};

test('accepts a valid business', () => {
  const { errors, value } = validateBusinessInput(valid);
  assert.deepEqual(errors, []);
  assert.equal(value.name, 'My Clinic');
  assert.equal(value.days, '1,2,3,4,5,6');
  assert.equal(value.slot_minutes, 30);
  assert.deepEqual(value.services, [{ name: 'Consultation', minutes: 30 }]);
});

test('rejects a business without name or services', () => {
  const { errors } = validateBusinessInput({ phone_number_id: 'x' });
  assert.ok(errors.some((e) => e.includes('name')));
  assert.ok(errors.some((e) => e.includes('at least one service')));
});

test('rejects close_hour before open_hour', () => {
  const { errors } = validateBusinessInput({ ...valid, open_hour: 18, close_hour: 9 });
  assert.ok(errors.some((e) => e.includes('close_hour must be after')));
});

test('rejects an invalid phone_number_id', () => {
  const { errors } = validateBusinessInput({ ...valid, phone_number_id: 'has spaces!' });
  assert.ok(errors.some((e) => e.includes('phone_number_id')));
});

test('normalises days and removes duplicates', () => {
  const { value } = validateBusinessInput({ ...valid, days: [1, 1, 3, 9] });
  assert.equal(value.days, '1,3');
});

test('rejects a service with bad duration', () => {
  const { errors } = validateBusinessInput({ ...valid, services: [{ name: 'X', minutes: 1 }] });
  assert.ok(errors.some((e) => e.includes('minutes')));
});

test('partial mode does not require fields', () => {
  const { errors, value } = validateBusinessInput({ open_hour: 10 }, { partial: true, requireServices: false });
  assert.deepEqual(errors, []);
  assert.equal(value.open_hour, 10);
  assert.equal(value.name, undefined);
});

test('accepts a valid IANA timezone and rejects junk', () => {
  assert.deepEqual(validateBusinessInput({ ...valid, timezone: 'Asia/Kolkata' }).errors, []);
  assert.equal(validateBusinessInput({ ...valid, timezone: 'Asia/Kolkata' }).value.timezone, 'Asia/Kolkata');
  assert.equal(validateBusinessInput({ ...valid, timezone: null }).value.timezone, null);
  assert.ok(
    validateBusinessInput({ ...valid, timezone: 'Mars/Olympus' }).errors.some((e) => e.includes('timezone')),
  );
});

test('normalises service buffers, prices and resource ids', () => {
  const { errors, value } = validateBusinessInput({
    ...valid,
    services: [
      { name: ' Colour ', minutes: 90, buffer_minutes: 15, price_cents: 4500, resource_ids: [2, 2, 3] },
      { name: 'Trim', minutes: 30, buffer_minutes: 0 },
    ],
  });
  assert.deepEqual(errors, []);
  assert.deepEqual(value.services[0], {
    name: 'Colour',
    minutes: 90,
    buffer_minutes: 15,
    price_cents: 4500,
    resource_ids: [2, 3],
  });
  assert.equal(value.services[1].buffer_minutes, undefined);
});

test('rejects out-of-range service buffers and prices', () => {
  const { errors } = validateBusinessInput({
    ...valid,
    services: [{ name: 'X', minutes: 30, buffer_minutes: 500, price_cents: -1 }],
  });
  assert.ok(errors.some((e) => e.includes('buffer_minutes')));
  assert.ok(errors.some((e) => e.includes('price_cents')));
});

test('the channel path requires the numeric Meta Phone Number ID', () => {
  const strict = { partial: true, requireServices: false, strictPhoneNumberId: true };
  const bad = validateBusinessInput({ phone_number_id: 'pn_1234' }, strict);
  assert.ok(bad.errors.some((e) => e.includes('numeric')));
  const good = validateBusinessInput({ phone_number_id: '123456789012345' }, strict);
  assert.deepEqual(good.errors, []);
  assert.equal(good.value.phone_number_id, '123456789012345');
  // The admin/seed path still accepts internal placeholder ids.
  const lenient = validateBusinessInput({ phone_number_id: 'b_abc123' }, { partial: true, requireServices: false });
  assert.deepEqual(lenient.errors, []);
});
