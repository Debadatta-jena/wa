import "server-only";

import { headers } from "next/headers";

import { apiBase } from "@/lib/api";

/**
 * The client IP as seen through the proxy, forwarded to the API so its per-IP
 * login limits apply per visitor instead of one shared bucket for the whole
 * dashboard. Only the last X-Forwarded-For hop is trusted (the proxy appends
 * the real address); without a proxy nothing is sent and the API uses the
 * socket address as before.
 */
async function clientIpHeader(): Promise<Record<string, string>> {
  try {
    const store = await headers();
    const forwarded = store
      .get("x-forwarded-for")
      ?.split(",")
      .map((hop) => hop.trim())
      .filter(Boolean)
      .at(-1);
    const ip = forwarded || store.get("x-real-ip")?.trim();
    return ip ? { "x-forwarded-for": ip } : {};
  } catch {
    return {};
  }
}

export interface AuthSessionResponse {
  token?: string;
  expires_at: number;
  refresh_token?: string;
  refresh_expires_at?: number;
  two_factor_required?: boolean;
  challenge?: string;
  user?: { id: number; email: string; name?: string | null; two_factor_enabled?: boolean };
  businesses?: unknown[];
}

/** POST to an unauthenticated auth endpoint on the API. Never throws. */
export async function postAuth<T>(
  path: string,
  body: unknown,
): Promise<{ ok: true; data: T } | { ok: false; error: string; status: number }> {
  try {
    const response = await fetch(`${apiBase()}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(await clientIpHeader()) },
      body: JSON.stringify(body ?? {}),
      cache: "no-store",
      signal: AbortSignal.timeout(15000),
    });
    const data = (await response.json().catch(() => ({}))) as { error?: unknown };
    if (!response.ok) {
      return {
        ok: false,
        status: response.status,
        error: typeof data?.error === "string" ? data.error : `Request failed (${response.status}).`,
      };
    }
    return { ok: true, data: data as T };
  } catch {
    return { ok: false, status: 0, error: "Could not reach the booking API. Make sure it is running." };
  }
}
