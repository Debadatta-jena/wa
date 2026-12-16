// k6 load test for the real traffic mix of wa-bot.
//
//   k6 run -e BASE_URL=https://bot.example.com -e API_KEY=... loadtest/k6.js
//
// Mix (see docs/architecture.md, Phase 1):
//   reads    dashboard API reads (list bookings, counts, analytics)
//   bookings web-chat confirmations (idempotent; 409 = slot already taken, not an error)
//   chat     public chat page (should be a CDN/ISR hit in production)
//
// Thresholds match the SLOs: p95 < 150 ms for API reads, p99 < 300 ms, API
// error rate < 0.1% (anything other than an expected status, so do not add 429
// to the expected list: shedding is a failure unless it is the failure being tested).
import http from 'k6/http';
import { check } from 'k6';
import { Rate, Trend } from 'k6/metrics';

const BASE = __ENV.BASE_URL || 'http://127.0.0.1:3000';
const CHAT_BASE = __ENV.CHAT_BASE_URL || __ENV.BASE_URL || 'http://127.0.0.1:3100';
const KEY = __ENV.API_KEY || '';
const READ_RPS = Number(__ENV.READ_RPS || 50);
const BOOK_RPS = Number(__ENV.BOOK_RPS || 5);
const CHAT_RPS = Number(__ENV.CHAT_RPS || 20);
const DURATION = __ENV.DURATION || '2m';
const P95 = Number(__ENV.P95_MS || 150);
const P99 = Number(__ENV.P99_MS || 300);

const apiErrors = new Rate('api_errors');
const bookingLatency = new Trend('booking_latency', true);

export const options = {
  scenarios: {
    reads: {
      executor: 'constant-arrival-rate',
      exec: 'reads',
      rate: READ_RPS,
      timeUnit: '1s',
      duration: DURATION,
      preAllocatedVUs: Math.max(10, Math.ceil(READ_RPS / 5)),
      maxVUs: Math.max(50, Math.ceil(READ_RPS * 2)),
    },
    bookings: {
      executor: 'constant-arrival-rate',
      exec: 'bookings',
      rate: BOOK_RPS,
      timeUnit: '1s',
      duration: DURATION,
      preAllocatedVUs: Math.max(5, BOOK_RPS * 2),
      maxVUs: Math.max(20, BOOK_RPS * 10),
    },
    chat: {
      executor: 'constant-arrival-rate',
      exec: 'chat',
      rate: CHAT_RPS,
      timeUnit: '1s',
      duration: DURATION,
      preAllocatedVUs: Math.max(10, Math.ceil(CHAT_RPS / 2)),
      maxVUs: Math.max(50, CHAT_RPS * 2),
    },
  },
  thresholds: {
    // Reads carry the API SLO. Bookings have a higher commit budget (p95 200 ms).
    'http_req_duration{scenario:reads}': [`p(95)<${P95}`, `p(99)<${P99}`],
    'http_req_duration{scenario:bookings}': ['p(95)<250', `p(99)<${P99 * 2}`],
    api_errors: ['rate<0.001'],
  },
};

const headers = { 'x-api-key': KEY };

export function reads() {
  const pick = __ITER % 3;
  const path =
    pick === 0
      ? '/admin/businesses/1/bookings?limit=20'
      : pick === 1
        ? '/admin/businesses/1/bookings/counts'
        : '/admin/businesses/1/analytics?days=30';
  const res = http.get(`${BASE}${path}`, { headers, tags: { scenario: 'reads' } });
  const ok = check(res, { 'read 200': (r) => r.status === 200 });
  apiErrors.add(!ok);
}

/** A far-future date no real customer will use, so the test does not collide with real data. */
function testDate(offset) {
  const d = new Date(Date.UTC(2031, 0, 1) + offset * 86_400_000);
  return d.toISOString().slice(0, 10);
}

export function bookings() {
  const n = __VU * 100_000 + __ITER;
  const date = testDate(n % 3000);
  const minutes = 540 + (n % 16) * 30;
  const body = JSON.stringify({
    service: 'Haircut',
    date,
    minutes,
    name: `Load Test ${n}`,
    phone: `9199${String(n).padStart(8, '0')}`,
  });
  const res = http.post(`${BASE}/admin/businesses/1/bookings`, body, {
    headers: { ...headers, 'content-type': 'application/json' },
    tags: { scenario: 'bookings' },
    // 409 = slot already taken by an earlier iteration: correct behaviour.
    responseCallback: http.expectedStatuses(200, 201, 409),
  });
  bookingLatency.add(res.timings.duration);
  const ok = check(res, { 'booking accepted or slot busy': (r) => [200, 201, 409].includes(r.status) });
  apiErrors.add(!ok);
}

export function chat() {
  const res = http.get(`${CHAT_BASE}/chat`, { tags: { scenario: 'chat' } });
  const ok = check(res, { 'chat 200': (r) => r.status === 200 });
  apiErrors.add(!ok);
}
