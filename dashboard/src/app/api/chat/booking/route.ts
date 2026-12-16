import { apiBase } from "@/lib/api";
import { getPrimaryBusiness } from "@/lib/data";

export const dynamic = "force-dynamic";

// The public chat window calls this route. It runs server-side so the admin key
// never reaches the browser, and it throttles per client IP because the route is
// reachable without signing in. A single standalone instance keeps this in
// memory; Caddy can add an edge limit on top.
const WINDOW_MS = 10 * 60 * 1000;
const MAX_ATTEMPTS = 8;
const attempts = new Map<string, number[]>();

function throttled(client: string, now = Date.now()): boolean {
  const recent = (attempts.get(client) ?? []).filter((at) => now - at < WINDOW_MS);
  recent.push(now);
  attempts.set(client, recent);
  if (attempts.size > 5000) {
    for (const [key, times] of attempts) {
      if (!times.length || now - times[times.length - 1] > WINDOW_MS) attempts.delete(key);
    }
  }
  return recent.length > MAX_ATTEMPTS;
}

interface BookingBody {
  service?: unknown;
  date?: unknown;
  minutes?: unknown;
  name?: unknown;
  phone?: unknown;
}

function text(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

export async function POST(request: Request): Promise<Response> {
  const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  const client = forwarded || request.headers.get("x-real-ip")?.trim() || "local";
  if (throttled(client)) {
    return Response.json(
      { error: "Too many booking attempts from this connection. Please try again in a few minutes." },
      { status: 429 },
    );
  }

  let body: BookingBody;
  try {
    body = (await request.json()) as BookingBody;
  } catch {
    return Response.json({ error: "Invalid request." }, { status: 400 });
  }

  const payload = {
    service: text(body?.service, 80),
    date: text(body?.date, 10),
    minutes: Number(body?.minutes),
    name: text(body?.name, 120),
    phone: text(body?.phone, 32),
  };
  if (
    !payload.service ||
    !/^\d{4}-\d{2}-\d{2}$/.test(payload.date) ||
    !Number.isInteger(payload.minutes) ||
    payload.minutes < 0 ||
    payload.minutes > 1439 ||
    !payload.name ||
    !payload.phone
  ) {
    return Response.json({ error: "Please check the booking details and try again." }, { status: 400 });
  }

  const key = process.env.DASHBOARD_KEY?.trim();
  if (!key) {
    return Response.json({ error: "Online booking is not configured on this server." }, { status: 503 });
  }

  const { business } = await getPrimaryBusiness();
  if (!business) {
    return Response.json({ error: "Online booking is not available right now." }, { status: 503 });
  }

  try {
    const res = await fetch(`${apiBase()}/admin/businesses/${business.id}/bookings`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": key },
      body: JSON.stringify(payload),
      cache: "no-store",
      signal: AbortSignal.timeout(8000),
    });
    const data: unknown = await res.json().catch(() => ({}));
    return Response.json(data, { status: res.status });
  } catch {
    return Response.json(
      { error: "The booking system is unavailable right now. Please try again." },
      { status: 502 },
    );
  }
}
