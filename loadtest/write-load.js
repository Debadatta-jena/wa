// Zero-dependency write-path load generator for the demo message endpoint.
//
//   BASE=http://127.0.0.1:3101 CONCURRENCY=32 DURATION_MS=8000 node loadtest/write-load.js
//
// It drives POST /simulate ("book a haircut" is the write-heavy deterministic
// turn) for a stream of new customers, awaiting the full bot turn (message
// rows, contact, session, outbox), and prints throughput, latency percentiles
// and status codes as JSON.
//
// This is a LOCAL baseline on the machine that runs it - not a production
// benchmark. Run the same script against a staging instance on the target VM
// (with SQLITE_SYNCHRONOUS=FULL) before quoting capacity numbers.

const BASE = (process.env.BASE || 'http://127.0.0.1:3101').replace(/\/+$/, '');
const CONCURRENCY = Math.max(1, Number(process.env.CONCURRENCY) || 16);
const DURATION_MS = Math.max(1000, Number(process.env.DURATION_MS) || 8000);
const TEXT = process.env.TEXT || 'hello';
const PHONE_NUMBER_ID = process.env.PHONE_NUMBER_ID || 'demo';

const times = [];
const statuses = {};
let running = true;
// Every request is a brand-new customer, so each turn starts from a clean
// session (a pooled number would continue the previous booking flow).
let sequence = Number(process.env.START) || 0;
function nextCustomer() {
  sequence += 1;
  return `9197${String(sequence).padStart(8, '0')}`;
}

async function worker() {
  while (running) {
    const from = nextCustomer();
    const started = process.hrtime.bigint();
    try {
      const res = await fetch(`${BASE}/simulate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ phone_number_id: PHONE_NUMBER_ID, from, text: TEXT }),
      });
      await res.arrayBuffer();
      statuses[res.status] = (statuses[res.status] ?? 0) + 1;
    } catch {
      statuses.error = (statuses.error ?? 0) + 1;
    }
    times.push(Number(process.hrtime.bigint() - started) / 1e6);
  }
}

const startedAt = Date.now();
setTimeout(() => {
  running = false;
}, DURATION_MS);
await Promise.all(Array.from({ length: CONCURRENCY }, worker));

const elapsed = (Date.now() - startedAt) / 1000;
times.sort((a, b) => a - b);
const at = (p) => Number(times[Math.min(times.length - 1, Math.floor(times.length * p))].toFixed(1));
console.log(
  JSON.stringify({
    base: BASE,
    concurrency: CONCURRENCY,
    duration_s: Number(elapsed.toFixed(1)),
    requests: times.length,
    rps: Math.round(times.length / elapsed),
    p50_ms: at(0.5),
    p95_ms: at(0.95),
    p99_ms: at(0.99),
    max_ms: Number(times[times.length - 1].toFixed(1)),
    statuses,
  }),
);
if (Object.keys(statuses).some((status) => status !== '200')) process.exitCode = 1;
