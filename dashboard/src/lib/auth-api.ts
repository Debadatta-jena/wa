import "server-only";

import { apiBase } from "@/lib/api";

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
      headers: { "content-type": "application/json" },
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
