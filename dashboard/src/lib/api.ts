import "server-only";

import { cookies } from "next/headers";

import { SESSION_COOKIE, verifySession } from "@/lib/session";
import type { ApiResult } from "@/lib/types";

/** Base URL of the existing booking bot API. Server-side only. */
export function apiBase(): string {
  return (process.env.API_URL || "http://localhost:3000").replace(/\/+$/, "");
}

function adminKey(): string | undefined {
  const key = process.env.DASHBOARD_KEY;
  return key && key.trim() ? key.trim() : undefined;
}

/**
 * How a server-side call authenticates:
 * - `user`: the signed-in staff member's opaque session (tenant isolation is
 *   enforced by the API against their memberships).
 * - `key`: the legacy shared admin key (only for the public chat fallback).
 * - `none`: public endpoints that need no credentials (cached chat profile).
 */
export type ApiAuth = "user" | "key" | "none";

interface RequestOptions {
  method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  body?: unknown;
  auth?: ApiAuth;
  /** Abort after this many milliseconds. Defaults to 7000ms. */
  timeoutMs?: number;
  /** Cache the response in the Next.js data cache for this many seconds. */
  revalidateSeconds?: number;
  /** Use this bearer token instead of reading the session cookie. */
  token?: string;
}

interface ErrorBody {
  error?: unknown;
  details?: unknown;
}

function extractError(body: unknown, fallback: string): { error: string; details?: string[] } {
  if (body && typeof body === "object") {
    const parsed = body as ErrorBody;
    const error = typeof parsed.error === "string" && parsed.error ? parsed.error : fallback;
    const details = Array.isArray(parsed.details)
      ? parsed.details.filter((d): d is string => typeof d === "string")
      : undefined;
    return { error, details: details && details.length ? details : undefined };
  }
  return { error: fallback };
}

type AuthHeaders =
  | { ok: true; headers: Record<string, string> }
  | { ok: false; failure: Extract<ApiResult<never>, { ok: false }> };

async function authHeaders(auth: ApiAuth, token?: string): Promise<AuthHeaders> {
  if (auth === "none") return { ok: true, headers: {} };
  if (auth === "key") {
    const key = adminKey();
    return key
      ? { ok: true, headers: { "x-api-key": key } }
      : {
          ok: false,
          failure: {
            ok: false,
            status: 500,
            error: "DASHBOARD_KEY is not configured on the dashboard server.",
            notFound: false,
          },
        };
  }
  // A caller-provided token is already the raw API session token.
  if (token) return { ok: true, headers: { authorization: `Bearer ${token}` } };
  const cookieValue = (await cookies()).get(SESSION_COOKIE)?.value;
  const payload = cookieValue ? await verifySession(cookieValue) : null;
  return payload
    ? { ok: true, headers: { authorization: `Bearer ${payload.token}` } }
    : {
        ok: false,
        failure: {
          ok: false,
          status: 401,
          error: "Your session expired. Sign in again.",
          notFound: false,
        },
      };
}

/**
 * Call the booking API from the server. Never throws: failures are returned as
 * a discriminated union so pages can render real error/empty states.
 */
export async function apiRequest<T>(path: string, options: RequestOptions = {}): Promise<ApiResult<T>> {
  const { method = "GET", body, timeoutMs = 7000, revalidateSeconds, auth: authMode = "user", token } = options;

  const auth = await authHeaders(authMode, token);
  if (!auth.ok) return auth.failure;

  const url = `${apiBase()}${path.startsWith("/") ? path : `/${path}`}`;

  try {
    const res = await fetch(url, {
      method,
      headers: {
        ...auth.headers,
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      ...(revalidateSeconds && method === "GET"
        ? { next: { revalidate: revalidateSeconds } }
        : { cache: "no-store" }),
      signal: AbortSignal.timeout(timeoutMs),
    });

    const text = await res.text();
    let parsed: unknown = undefined;
    if (text) {
      try {
        parsed = JSON.parse(text) as unknown;
      } catch {
        parsed = text;
      }
    }

    if (!res.ok) {
      const { error, details } = extractError(parsed, `API returned ${res.status}`);
      return {
        ok: false,
        status: res.status,
        error,
        details,
        notFound: res.status === 404,
      };
    }

    return { ok: true, data: parsed as T };
  } catch (err) {
    const message =
      err instanceof Error && err.name === "TimeoutError"
        ? "The API server did not respond in time."
        : err instanceof Error && err.name === "AbortError"
          ? "The API request was aborted."
          : "Could not reach the API server.";
    return { ok: false, status: 0, error: message, notFound: false };
  }
}

export function apiGet<T>(path: string, timeoutMs = 7000): Promise<ApiResult<T>> {
  return apiRequest<T>(path, { method: "GET", timeoutMs });
}

/** Validate a bearer token (used before trusting a session cookie's contents). */
export function apiGetWithToken<T>(path: string, token: string): Promise<ApiResult<T>> {
  return apiRequest<T>(path, { method: "GET", token });
}

/**
 * GET that is cached in Next's data cache and needs no credentials. Only for
 * public, slow-changing data (the customer chat profile); anything staff can
 * change and then expect to see immediately must stay uncached.
 */
export function apiGetCached<T>(path: string, revalidateSeconds: number): Promise<ApiResult<T>> {
  return apiRequest<T>(path, { method: "GET", auth: "none", revalidateSeconds });
}

export function apiSend<T>(
  method: "POST" | "PATCH" | "PUT" | "DELETE",
  path: string,
  body?: unknown,
): Promise<ApiResult<T>> {
  return apiRequest<T>(path, { method, body });
}

/**
 * Stream a binary/text response (CSV, .ics) from the API. Errors are returned
 * as `{ ok: false }` so route handlers can answer with a small JSON error.
 */
export async function apiDownload(
  path: string,
): Promise<{ ok: true; response: Response } | { ok: false; status: number; error: string }> {
  const auth = await authHeaders("user");
  if (!auth.ok) {
    return { ok: false, status: auth.failure.status || 500, error: auth.failure.error };
  }
  const url = `${apiBase()}${path.startsWith("/") ? path : `/${path}`}`;
  try {
    const response = await fetch(url, {
      headers: auth.headers,
      cache: "no-store",
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) {
      const text = await response.text();
      let error = `API returned ${response.status}`;
      try {
        const parsed = JSON.parse(text) as { error?: unknown };
        if (typeof parsed.error === "string") error = parsed.error;
      } catch {
        // keep the status-based message
      }
      return { ok: false, status: response.status, error };
    }
    return { ok: true, response };
  } catch {
    return { ok: false, status: 502, error: "Could not reach the API server." };
  }
}

export function qs(params: Record<string, string | number | undefined | null>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== "") {
      search.set(key, String(value));
    }
  }
  const out = search.toString();
  return out ? `?${out}` : "";
}
