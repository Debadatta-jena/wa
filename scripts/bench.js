// Local read-path benchmark for the API (no dependencies).
//
//   node scripts/bench.js
//   BASE=http://127.0.0.1:3000 API_KEY=... node scripts/bench.js
//
// Measures loopback throughput and latency percentiles for the dashboard's
// hottest reads. It is NOT a load test of production infrastructure: run k6
// (loadtest/k6.js) against a staging deployment for that.
import http from 'node:http';

const base = new URL(process.env.BASE || 'http://127.0.0.1:3000');
const key = process.env.API_KEY || process.env.ADMIN_KEY || 'dev-admin-key-0123456789';
const businessId = Number(process.env.BUSINESS_ID) || 1;
const agent = new http.Agent({ keepAlive: true, maxSockets: 64 });

function once(path) {
  return new Promise((resolve, reject) => {
    const started = process.hrtime.bigint();
    const req = http.request(
      {
        host: base.hostname,
        port: base.port || 80,
        path,
        agent,
        headers: { 'x-api-key': key },
      },
      (res) => {
        res.resume();
        res.on('end', () =>
          resolve({ ms: Number(process.hrtime.bigint() - started) / 1e6, status: res.statusCode }),
        );
      },
    );
    req.on('error', reject);
    req.end();
  });
}

async function bench(label, path, total, concurrency) {
  const times = [];
  const statuses = {};
  let next = 0;
  const started = Date.now();
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (next < total) {
        next += 1;
        const r = await once(path);
        times.push(r.ms);
        statuses[r.status] = (statuses[r.status] ?? 0) + 1;
      }
    }),
  );
  const elapsed = (Date.now() - started) / 1000;
  times.sort((a, b) => a - b);
  const at = (p) => times[Math.min(times.length - 1, Math.floor(times.length * p))].toFixed(1);
  return {
    label,
    requests: total,
    rps: Math.round(total / elapsed),
    p50_ms: Number(at(0.5)),
    p95_ms: Number(at(0.95)),
    p99_ms: Number(at(0.99)),
    max_ms: Number(times[times.length - 1].toFixed(1)),
    statuses,
  };
}

const results = [];
for (const [label, path, total, concurrency] of [
  ['healthz', '/healthz', 1000, 32],
  ['bookings', `/admin/businesses/${businessId}/bookings?limit=20`, 1000, 32],
  ['bookings.counts', `/admin/businesses/${businessId}/bookings/counts`, 1000, 32],
  ['analytics', `/admin/businesses/${businessId}/analytics?days=30`, 300, 16],
]) {
  results.push(await bench(label, path, total, concurrency));
}

for (const row of results) console.log(JSON.stringify(row));
const failed = results.some((r) => Object.keys(r.statuses).some((s) => s !== '200'));
if (failed) process.exitCode = 1;
