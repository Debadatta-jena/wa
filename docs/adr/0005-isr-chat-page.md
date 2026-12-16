# ADR 0005 — ISR-cached public chat page

**Status:** accepted (2026-12)

## Context
The public `/chat` page renders the business profile (name, services, hours, timezone)
and then runs the deterministic booking engine in the browser. It was `force-dynamic`,
so every view rendered on the Next.js origin. A 100k views/s burst would be impossible
to serve from one VM, yet the profile changes only when staff edit settings.

## Options
1. Keep `force-dynamic` — every view hits the origin.
2. Fully static at build time — settings changes would require a rebuild.
3. ISR with `revalidate = 60` and a data-cached profile fetch; live availability and
   booking still go straight to the API from the browser.

## Decision
Option 3. `apiGetCached` opts a single GET into Next's data cache; `/chat` exports
`revalidate = 60`. Everything staff expect to see immediately (bookings, counts,
analytics) stays `no-store`.

## Consequences
- A settings change can take up to 60 s to appear on `/chat` (availability and prices
  are still validated by the API at booking time, so correctness is unaffected).
- With a CDN in front, the origin only handles cache misses; required hit ratio for
  100k views/s is 99.95%.
- If the API is down at revalidation time, the last good page or the built-in fallback
  profile is served.
