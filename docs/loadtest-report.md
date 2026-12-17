# Load & chaos verification report (Phase 5, partial)

Environment: Windows development laptop, Node 24 (`node --version`), loopback HTTP, no
TLS/proxy, k6 installed locally, Docker not installed. API and browser share the same
CPU as the k6 process, so high-rate numbers are a lower bound of what a dedicated VM + a
separate load generator would show. Nothing in this report is extrapolated without the
word ESTIMATE; every number below was measured.

## What ran

| Test | Command / setup | Result |
|---|---|---|
| Read bench | `node scripts/bench.js` vs API on :3000 (live data, 13 bookings) | healthz 2,532 rps p95 20.0 ms; bookings list 1,653 rps p95 24.7 ms; counts 2,463 rps p95 14.3 ms; analytics 547 rps p95 32.0 ms (all 200) |
| Write bench | 400 `createBooking` calls on a DB copy (16 extra resources) | 352 inserted, 48 rejected (closed Sunday), **59 writes/s**, p50 1.63 ms, p95 116.7 ms, p99 130.6 ms |
| k6 steady mix | `READ_RPS=50 BOOK_RPS=5 CHAT_RPS=20 DURATION=20s` vs temp API copy + dashboard `/chat` | 1,503 checks, **0 failed**, booking p95 15.5 ms, overall p95 5.9 ms |
| k6 realistic peak reads+writes | `READ_RPS=300 BOOK_RPS=42 CHAT_RPS=1 DURATION=10s` | 3,433 checks, **0 failed**, booking p95 22.3 ms, overall p95 17.9 ms |
| k6 reads at 10k-salon peak | `READ_RPS=750 BOOK_RPS=1 CHAT_RPS=1 DURATION=10s` | 7,522 checks, 0 errors, p95 **148.9 ms** (SLO 150 ms — at the single-process ceiling) |
| k6 full 10k-salon peak mix | `READ_RPS=750 BOOK_RPS=42 CHAT_RPS=104 DURATION=20s` | 16.0% failed checks, p95 1.87 s, 917 dropped iterations — **SLO missed on this host** |
| k6 stress-to-failure | `READ_RPS=1500 BOOK_RPS=10 CHAT_RPS=1 DURATION=15s` | 39.2% failed checks, p95 1.33 s, 1,177 dropped iterations; process stayed up |
| Chaos: kill API | `Stop-Process` on the API PID, request `/bookings` in dashboard, restart API | Dashboard answered **200** with an explicit "API unreachable" error card (no crash, no stale data); after restart `/healthz` 200, 13 bookings and `GS-E3EGF9` intact |
| Chaos: slot race | `tests/db.test.js` + `tests/limits.test.js` (190 tests total) | DB rejects duplicate confirmed slot; cancelled rows do not block; load shed returns 503 + Retry-After, never sheds health/metrics |
| Load shedding | `/metrics` after the k6 runs on the temp API | `wa_bot_http_5xx_total` = 0, no `http_shed_total` observed |

### Diagnosis of the missed test (not hand-waved)

After the full-peak run, the temp API's `/metrics` showed **0** `http_5xx` and **0**
shed responses, while k6 reported 2,729 failed checks. The failed checks were therefore
not API error responses; they were client-side connection/timeout failures while k6, the
API, the dashboard and the SQLite writer competed for the same laptop CPU. The read-only
run at the same 750 rps produced 0 errors at p95 149 ms, and the write-only-at-peak run
(42 writes/s + 300 reads/s) produced 0 errors at p95 18 ms. Conclusion: a single 2-vCPU
equivalent process is already at its ceiling at ~750 mixed reads/s; the design's **4 API
replicas** remain required for the 10k-salon peak, and k6 must run from a separate host
to measure that properly.

## Not verified here (gaps and closure plan)

| Item | Status | How to close |
|---|---|---|
| 100k cached chat views/s at the edge | Not run (no CDN/staging domain). Origin-side proof: `/chat` is now ISR-static (`x-nextjs-cache: HIT`, `s-maxage=60`, 11.2 KB HTML) | Put a CDN in front of staging and run a geo-distributed k6/cloud load test against the CDN URL; confirm hit ratio ≥ 99.95% |
| 2h+ soak | Not run (time) | `k6 run -e DURATION=2h -e READ_RPS=300 -e BOOK_RPS=42 ...` on staging |
| Multi-instance / DB failover chaos | Not possible (no Docker/Postgres/managed infra) | After Postgres migration: kill primary, measure failover RTO; kill API replicas behind LB |
| Meta outage injection | Covered by unit tests (5xx → backoff, 4xx → dead) and outbox design; not tested against live Meta | Staging with a mock Graph endpoint (`WA_BASE_URL`) or fault proxy |
| Docker build / compose / Caddy | Not run (Docker not installed) | `docker compose up -d --build` on the target VPS; `SMOKE_URL` smoke test |
| Peak throughput in production topology | ESTIMATE: 4 API replicas × 500 rps = 2,000 rps capacity for ~950 peak rps | Re-run `loadtest/k6.js` from a second host against staging |

## Verdict against targets

| Target | Status |
|---|---|
| p50 < 50 ms, p95 < 150 ms, p99 < 300 ms (API reads) | **Pass at measured single-process rates up to 750 reads/s p95 149 ms**; p99 not printed per scenario in the last run, earlier bench p99 33 ms. Missed when mixing full peak reads + writes + chat on one laptop with a co-located generator |
| Error rate < 0.1% at peak | Pass for steady, peak-writes and read-only runs (0 errors); failed in the co-located overload run for host-capacity reasons diagnosed above |
| Zero loss of acknowledged writes | Structural: `synchronous=FULL` in production + WAL; verified data survives process kill/restart (`GS-E3EGF9`, 13 bookings). Power-loss test not possible |
| Graceful degradation under overload | Pass: 503 + Retry-After shedding with health/metrics exempt (unit-tested); process survived the 1,500 rps stress run; dashboard degrades to an error card when the API is down |
| Availability 99.95% multi-AZ | **Not met by design yet** — single VM is ~99.9%; requires the Postgres multi-AZ + replica phase (trigger documented in `docs/risks.md`) |
| 100k units in 1 second | Accepted only as CDN-cached chat views; not measured end-to-end (closure plan above) |

## Update (2026-12-17): write-path ceiling and analytics cache

Same laptop, isolated API instance on a temporary database, `ROLE=api`,
`SQLITE_SYNCHRONOUS=FULL`, one process. Tools are committed (`loadtest/write-load.js`,
`scripts/bench.js` with `BUSINESS_ID`).

| Test | Command | Measured |
|---|---|---|
| Write path (full bot turn: contact, session, 2 messages, outbox) | `TEXT="book a haircut" node loadtest/write-load.js`, 8 s per level | concurrency 8: **52 turns/s**, p50 151 ms, p95 159 ms; concurrency 32: **54/s**, p50 587 ms, p95 630 ms; concurrency 64: **53/s**, p50 1,180 ms, p95 1,192 ms - saturated at ~53/s, latency grows linearly |
| Read bench | `BUSINESS_ID=1 node scripts/bench.js` (1,400+ message rows) | healthz 2,849 rps p95 15.9 ms; bookings list 1,718 rps p95 19.7 ms; counts 2,463 rps p95 14.1 ms; analytics **19 rps**, p95 **865 ms** |
| Analytics after the 60 s TTL cache | same bench | analytics **1,563 rps**, p95 **33 ms** (~82x throughput) |
| Local LLM answer | `POST /public/businesses/:slug/chat` with qwen2.5:3b on CPU | **18.6 s** for one generated answer |

Why analytics was slower than the earlier run in this report (547 rps): the
aggregate scans messages/bookings, and this run had a much larger dataset after the
write load. The cache comparison above is on the same dataset, so it is like for like.

Interpretation for capacity: one API process sustains ~53 durable write turns/s. A
100k-user burst with 1% of users sending a message is 1,000 turns/s -> ~19 sharded
writers or Postgres; bookkeeping reads need a CDN for the public pages. The LLM path
must be queued (18.6 s per answer cannot be synchronous at burst).
