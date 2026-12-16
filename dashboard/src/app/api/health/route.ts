import { apiBase } from "@/lib/api";

export const dynamic = "force-dynamic";

interface HealthPayload {
  ok: boolean;
  reachable: boolean;
  uptime?: number;
  status?: number;
}

/** Public, unauthenticated health probe used by the header status dot. */
export async function GET(): Promise<Response> {
  try {
    const res = await fetch(`${apiBase()}/healthz`, {
      cache: "no-store",
      signal: AbortSignal.timeout(2500),
    });
    if (!res.ok) {
      const payload: HealthPayload = { ok: false, reachable: true, status: res.status };
      return Response.json(payload);
    }
    const body = (await res.json()) as { ok?: unknown; uptime?: unknown };
    const payload: HealthPayload = {
      ok: body.ok === true,
      reachable: true,
      uptime: typeof body.uptime === "number" ? body.uptime : undefined,
    };
    return Response.json(payload);
  } catch {
    const payload: HealthPayload = { ok: false, reachable: false };
    return Response.json(payload);
  }
}
