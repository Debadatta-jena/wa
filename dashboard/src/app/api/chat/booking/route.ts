import { apiBase } from "@/lib/api";

export const dynamic = "force-dynamic";

// The public chat window calls this route. It runs server-side so the browser
// never talks to the API directly (same-origin, no CORS), and it throttles per
// client IP because the route is reachable without signing in. A single
// standalone instance keeps this in memory; Caddy can add an edge limit on top.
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
  slug?: unknown;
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
  // Only the last hop is trustworthy: a client can send its own X-Forwarded-For
  // and the proxy appends the real address after it.
  const forwarded = request.headers
    .get("x-forwarded-for")
    ?.split(",")
    .map((hop) => hop.trim())
    .filter(Boolean)
    .at(-1);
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

  const slug = text(body?.slug, 80);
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

  try {
    let url: string;
    const headers: Record<string, string> = {
      "content-type": "application/json",
      "x-forwarded-for": client,
    };

    if (slug) {
      // Multi-tenant path: a public API endpoint throttles and validates again.
      url = `${apiBase()}/public/businesses/${encodeURIComponent(slug)}/bookings`;
    } else {
      // Legacy single-business /chat: resolve the first business with the key.
      const key = process.env.DASHBOARD_KEY?.trim();
      if (!key) {
        return Response.json({ error: "Online booking is not configured on this server." }, { status: 503 });
      }
      const list = await fetch(`${apiBase()}/admin/businesses?limit=1`, {
        headers: { "x-api-key": key },
        cache: "no-store",
        signal: AbortSignal.timeout(5000),
      });
      const businesses = list.ok ? ((await list.json()) as Array<{ id?: number }>) : [];
      const businessId = Array.isArray(businesses) ? businesses[0]?.id : undefined;
      if (!businessId) {
        return Response.json({ error: "Online booking is not available right now." }, { status: 503 });
      }
      url = `${apiBase()}/admin/businesses/${businessId}/bookings`;
      headers["x-api-key"] = key;
    }

    const res = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      cache: "no-store",
      signal: AbortSignal.timeout(8000),
    });
    const data: unknown = await res.json().catch(() => ({}));
    // Internal fields (business_id, customer phone) are not echoed to the page.
    const safe =
      data && typeof data === "object"
        ? {
            ...(typeof (data as { id?: unknown }).id === "number" ? { id: (data as { id: number }).id } : {}),
            ...(typeof (data as { reference?: unknown }).reference === "string"
              ? { reference: (data as { reference: string }).reference }
              : {}),
            ...(typeof (data as { error?: unknown }).error === "string"
              ? { error: (data as { error: string }).error }
              : {}),
            ...(Array.isArray((data as { slots?: unknown }).slots)
              ? { slots: (data as { slots: number[] }).slots }
              : {}),
          }
        : {};
    return Response.json(safe, { status: res.status });
  } catch {
    return Response.json(
      { error: "The booking system is unavailable right now. Please try again." },
      { status: 502 },
    );
  }
}
