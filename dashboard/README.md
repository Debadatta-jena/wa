# WhatsApp Booking Dashboard

A staff-facing management dashboard for the WhatsApp booking bot. It is a
separate Next.js 15 app that talks to the bot's Express API **server-side** with the
signed-in user's session. No API key is ever sent to the browser.

## Stack

- Next.js 15 (App Router, TypeScript, `src/` directory, `@/*` import alias)
- React 19
- Tailwind CSS 3.4.17 + PostCSS + Autoprefixer (hand-written shadcn-style components)
- No component or chart libraries

## Run locally

The bot API must be running first (from the repository root):

```powershell
npm start            # existing wa-bot API on http://localhost:3000
```

Then, inside `dashboard/`:

```powershell
copy .env.local.example .env.local   # first time only
npm install                          # first time only
npm run dev -- -p 3100
```

Open <http://localhost:3100>, sign up at `/signup` (or sign in) and use the dashboard.

Production-style build:

```powershell
npm run build
npm start -- -p 3100
```

> Do not run `npm install` in the repository root for the dashboard, and do not
> start the API from this folder. The dashboard lives entirely in `dashboard/`.

## Environment variables

Create `dashboard/.env.local` (git-ignored) from `.env.local.example`:

| Variable           | Required | Purpose                                                                 |
| ------------------ | -------- | ----------------------------------------------------------------------- |
| `API_URL`          | yes      | Base URL of the booking bot API. Default `http://localhost:3000`.       |
| `DASHBOARD_SECRET` | yes      | HMAC secret that signs the session envelope. Use 32+ random characters. |
| `DASHBOARD_KEY`    | no       | Admin key used only by the legacy single-business `/chat` fallback.     |
| `PUBLIC_API_URL`   | no       | Public API origin for the calendar link when it differs from the dashboard. |
| `PUBLIC_APP_URL`   | no       | Public origin used for billing redirects.                               |

Generate a production secret:

```powershell
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
```

None of these variables may be prefixed with `NEXT_PUBLIC_`. The dashboard uses no
`NEXT_PUBLIC_*` variables at all.

## Authentication and security

- `/login` posts email + password to a **Server Action**, which calls
  `POST /auth/login`. Passwords are verified by the API with scrypt; the dashboard
  never stores them.
- On success the server sets an `httpOnly`, `SameSite=Lax` cookie named `sid`
  (also `Secure` in production). It contains the opaque API session token and its
  expiry inside an HMAC-SHA256 envelope - **never** a password or API key.
- Sessions last **7 days** and are revoked by sign-out, password change or reset.
  `POST /logout` revokes the token at the API and clears the cookie.
- `src/middleware.ts` verifies the envelope on every request. Server layouts
  additionally validate the token with `GET /auth/me`, so revocation applies
  immediately even though the cookie is still signed.
- Every API call runs in a server component, server action or route handler using
  the signed-in user's bearer token; the API enforces business membership.
- If `DASHBOARD_SECRET` is missing or too short, the app falls back to a development
  constant and logs a loud warning. **Always set a strong secret before deploying.**

Verify no secret leaks into client bundles after a build:

```powershell
grep -R "dev-admin-key\|local-dev-dashboard-secret" .next
```

## What is implemented

- **Overview** `/` — owner-facing performance dashboard: a 7/30/90-day range switch over
  revenue, confirmed bookings, average ticket, today's revenue, upcoming appointments,
  new/active customers, messages, campaign delivery rate and outbox health, plus revenue,
  booking and message charts (auto-bucketed for longer ranges), top services by revenue and
  share, recent campaigns and the five most recent conversations. Numbers come from
  `GET /admin/businesses/:id/analytics`, aggregated server-side in the business timezone.
- **Conversations** `/conversations` — paginated customer list with last message/time and a
  thread view (`?customer=<phone>`) with role labels (Bot / Customer / Staff), delivery
  status badges, a 24-hour reply-window indicator and a **composer** with three modes:
  text and media (inside the 24h window) and approved templates (any time). Sends go
  through the API's durable outbox; after sending, the bot pauses for that contact and a
  "Hand back to bot" button resumes it.
- **Bookings** `/bookings` — status tabs with real totals, "upcoming only" filter applied
  server-side, timezone-aware when, price column, reminder state, cancel confirmation dialog,
  pagination, and a CSV export that mirrors the active filters.
- **Schedule** `/schedule` — manage bookable resources (add, pause/activate), business-wide
  **and per-resource** opening hours (per weekday, with lunch-break windows and
  "inherit business hours"), holiday closures (whole business or one resource), and a
  read-only waitlist with statuses.
- **Outbox** `/outbox` — status tabs, error text, attempt counts, pagination, and a retry
  button for dead jobs.
- **Broadcasts** `/broadcasts` — send one Meta-approved template to the whole opted-in
  audience, a tag segment, or a specific list of numbers, with live
  sent/queued/failed/skipped progress, a cancellable campaign list and a recipient
  drill-down (`?campaign=<id>`).
- **Contacts** `/contacts` — paginated opt-in/opt-out table with tags, tag filters, toggles
  and a CSV export (respects the active tag filter). Tags group customers for targeted
  campaigns and never affect consent.
- **Settings** `/settings` — PATCH form for name, currency, timezone, info, services
  (repeatable rows with duration and price), opening/closing hours, slot length, open days,
  bot model, and reminder template name/language. Validation `details[]` from the API are
  displayed. A **calendar feed** card shows the signed read-only `.ics` URL for staff
  calendar apps.
- **Customer chat** `/chat/<slug>` (and `/chat` for the first business) — a standalone chat
  window styled like WhatsApp. It is reachable from the sidebar (**Customer facing → Chat
  window**), from the banner on **Overview**, and from a shareable link card in **Settings**.
  It runs the same booking conversation the bot uses (services and prices, opening hours,
  availability, date/time parsing, name and mobile number, confirmation with a reference).
  A confirmed chat booking is saved as a real booking (source `chat`) through
  `/api/chat/booking` → `POST /public/businesses/:slug/bookings`, so it appears in
  **Bookings**, **Schedule**, contacts and revenue. Both the route and the API are
  throttled per IP (and per business), the slot is re-checked server-side, and a taken
  time is offered again with the times that are free.
- **Theme** — colours follow the OS light/dark preference. There is no in-app toggle; both
  palettes are exercised by the same semantic colour tokens.
- **Offline mode** — if the API is unreachable, the header shows an `offline` badge, a
  health dot polls `/api/health`, and pages render empty/error states instead of crashing.

## API endpoints used

- `POST /auth/login`, `POST /auth/logout`, `GET /auth/me`
- `POST /auth/signup`, `POST /auth/invitations/accept`, `GET /auth/invitations?token=`
- `POST /auth/password`, `POST /auth/password/reset-request`, `POST /auth/password/reset`
- `GET /admin/businesses/:id/staff`, `POST .../staff`, `POST .../staff/:userId/remove`
- `GET /admin/businesses/:id/audit`
- `GET /admin/businesses/:id/billing`, `POST .../billing/checkout`
- `GET /public/businesses/:slug`, `POST /public/businesses/:slug/bookings`
- `GET /admin/businesses` (only the signed-in user's businesses, or all for the platform key)
- `GET /admin/businesses/:id/bookings?status=&upcoming=&limit=&offset=`
- `GET /admin/businesses/:id/bookings/counts`
- `GET /admin/businesses/:id/bookings.csv?status=&upcoming=` (CSV passthrough via `/bookings/export`)
- `GET /admin/businesses/:id/calendar` (signed feed path shown in Settings)
- `GET /admin/businesses/:id/analytics?days=` (owner KPIs, daily series, revenue by service)
- `GET /admin/businesses/:id/conversations?limit=&offset=` (paginated inbox with `total`)
- `GET /admin/businesses/:id/messages?customer=&limit=`
- `POST /admin/businesses/:id/messages` (text, `template`, or `media`; 409 outside the
  24h window for text/media, or after opt-out)
- `GET /admin/outbox?status=&limit=&offset=`
- `POST /admin/outbox/:id/retry`
- `GET|POST /admin/businesses/:id/broadcasts`
- `GET /admin/businesses/:id/broadcasts/audience`
- `GET /admin/businesses/:id/broadcasts/:broadcastId` and `.../recipients`
- `POST /admin/businesses/:id/broadcasts/:broadcastId/cancel`
- `PATCH /admin/businesses/:id`

Optional/parallel endpoints, called defensively (404 → friendly empty state):

- `GET /admin/businesses/:id/contacts?limit=&offset=&tag=`
- `GET /admin/businesses/:id/contacts.csv?tag=` (CSV passthrough via `/contacts/export`)
- `GET /admin/businesses/:id/contacts/:phone`
- `GET /admin/businesses/:id/tags`
- `PUT /admin/businesses/:id/contacts/:phone/tags`
- `POST /admin/businesses/:id/contacts/:phone/opt-out`
- `POST /admin/businesses/:id/contacts/:phone/resume-bot`
- `POST /admin/bookings/:id/cancel`
- `POST /admin/businesses/:id/bookings` (create a booking; used by the public chat route)
- `GET|POST /admin/businesses/:id/resources`
- `PATCH /admin/businesses/:id/resources/:resourceId`
- `GET|PUT /admin/businesses/:id/hours` (business-wide or `resource_id`)
- `GET|POST /admin/businesses/:id/holidays`, `DELETE /admin/businesses/:id/holidays/:holidayId`
- `GET /admin/businesses/:id/waitlist`

## Not implemented yet

- SaaS billing/subscription metrics on the overview: it shows the *business's*
  booked revenue; subscription invoicing lives in Stripe.
- Real-time updates: data refreshes on navigation/reload; the health dot polls every
  15 seconds.
- Dark mode toggle: colors follow `prefers-color-scheme` automatically.
- Email delivery of invitations/reset links needs `MAIL_CMD` on the API; until then
  the dashboard shows a copyable invitation link.

## Project layout

```
dashboard/
  src/
    actions/            Server Actions (bookings, outbox, contacts, messages, schedule, settings)
    app/
      (dash)/           Authenticated shell + pages
      api/chat/         Public, throttled proxy that saves web-chat bookings
      api/health/       Public health proxy for the status dot
      chat/             Public WhatsApp-style customer chat window
      signup/           Create an account (or accept a staff invitation)
      staff/            Members, roles and invitations (owner)
      billing/          Plan, trial and Stripe checkout (owner)
      audit/            Audit trail (owner)
      login/            Sign-in page, reset flow and Server Actions
      logout/           POST logout route
      layout.tsx        Root layout
      globals.css       Tailwind base + CSS variables
    components/         shadcn-style UI primitives and feature components
    lib/                API client, session/auth, formatting, data loading
    middleware.ts       Cookie signature/expiry gate
```

## Docker

`dashboard/Dockerfile` builds the standalone Next.js server:

```bash
docker build -t wa-bot-dashboard .
docker run --rm -p 3100:3100 \
  -e API_URL=http://host.docker.internal:3000 \
  -e DASHBOARD_SECRET=... \
  wa-bot-dashboard
```

The repository `docker-compose.yml` wires the dashboard to the API container and to Caddy, which
serves the dashboard at `/` and proxies `/webhook*`, `/calendar/*`, `/healthz` and `/metrics` to the
API. The calendar feed URL shown in Settings resolves in this order: `PUBLIC_API_URL`, then
`API_URL` when it is a loopback address (local development), then the dashboard origin (Caddy
same-domain routing). Set `PUBLIC_API_URL` only when the API is published on a different host.

Responses carry `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`,
`Permissions-Policy` and (in production) HSTS from `next.config.ts`.
