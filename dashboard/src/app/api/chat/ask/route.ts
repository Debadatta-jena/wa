import { apiBase } from "@/lib/api";

export const dynamic = "force-dynamic";

// Free-text questions from the public chat window. The deterministic engine
// answers first; only messages it does not understand land here, where the API
// runs the tenant's flows -> knowledge base -> LLM pipeline. The route is
// reachable without signing in, so it throttles per client IP and the API
// throttles again.
const WINDOW_MS = 10 * 60 * 1000;
const MAX_MESSAGES = 20;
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
  return recent.length > MAX_MESSAGES;
}

export async function POST(request: Request): Promise<Response> {
  // Only the last hop is trustworthy (the proxy appends the real address).
  const forwarded = request.headers
    .get("x-forwarded-for")
    ?.split(",")
    .map((hop) => hop.trim())
    .filter(Boolean)
    .at(-1);
  const client = forwarded || request.headers.get("x-real-ip")?.trim() || "local";
  if (throttled(client)) {
    return Response.json(
      { error: "Too many messages from this connection. Please try again in a few minutes." },
      { status: 429 },
    );
  }

  let body: { slug?: unknown; text?: unknown };
  try {
    body = (await request.json()) as { slug?: unknown; text?: unknown };
  } catch {
    return Response.json({ error: "Invalid request." }, { status: 400 });
  }

  const slug = typeof body?.slug === "string" ? body.slug.trim().slice(0, 80) : "";
  const text = typeof body?.text === "string" ? body.text.trim().slice(0, 1000) : "";
  if (!slug || !text) {
    return Response.json({ error: "slug and text are required." }, { status: 400 });
  }

  try {
    const res = await fetch(`${apiBase()}/public/businesses/${encodeURIComponent(slug)}/chat`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": client },
      body: JSON.stringify({ text }),
      cache: "no-store",
      // The local model can take a while; the API caps a model call at 30 s.
      signal: AbortSignal.timeout(35_000),
    });
    const data = (await res.json().catch(() => ({}))) as {
      reply?: unknown;
      error?: unknown;
      quick_replies?: unknown;
    };
    const safe = {
      ...(typeof data.reply === "string" ? { reply: data.reply } : {}),
      ...(typeof data.error === "string" ? { error: data.error } : {}),
      ...(Array.isArray(data.quick_replies) ? { quick_replies: data.quick_replies } : {}),
    };
    return Response.json(safe, { status: res.status });
  } catch {
    return Response.json({ error: "The assistant is unavailable right now." }, { status: 502 });
  }
}
