import { NextResponse, type NextRequest } from "next/server";

import { signSession, verifySession } from "@/lib/session";

/**
 * Silent session refresh shared by the tenant dashboard and the operator
 * console. The middleware redirects here when the bearer cookie expired but a
 * signed refresh cookie is still present; this route rotates the refresh token
 * once and sends the browser back. Refresh tokens are single-use, so a race
 * with another tab answers 409 and is retried once - never looped forever.
 */
export interface RefreshOptions {
  accessCookie: string;
  refreshCookie: string;
  /** Cookie path: "/" for the tenant dashboard, "/ops" for the console. */
  cookiePath: string;
  loginPath: string;
  defaultNext: string;
  /** When set, only paths under it are valid destinations. */
  nextPrefix?: string;
}

function safeNext(raw: string | null, options: RefreshOptions): string {
  const next = raw ?? options.defaultNext;
  const sameOrigin = next.startsWith("/") && !next.startsWith("//") && !next.startsWith("/\\");
  const inScope =
    !options.nextPrefix ||
    next === options.nextPrefix ||
    next.startsWith(`${options.nextPrefix}/`);
  return sameOrigin && inScope ? next : options.defaultNext;
}

/** Secure only over TLS, matching the login cookies (see secureCookies()). */
function isSecure(request: NextRequest): boolean {
  const proto = (request.headers.get("x-forwarded-proto") ?? "").split(",")[0].trim().toLowerCase();
  if (proto) return proto === "https";
  return request.nextUrl.protocol === "https:";
}

function baseCookie(secure: boolean, path: string, maxAge: number) {
  return { httpOnly: true, sameSite: "lax" as const, secure, path, maxAge };
}

export async function refreshSession(
  request: NextRequest,
  options: RefreshOptions,
): Promise<NextResponse> {
  const next = safeNext(request.nextUrl.searchParams.get("next"), options);
  const retry = request.nextUrl.searchParams.get("retry") === "1";
  const redirect = (to: string) => NextResponse.redirect(new URL(to, request.url), { status: 303 });
  const login = () => redirect(`${options.loginPath}?next=${encodeURIComponent(next)}`);

  const secure = isSecure(request);
  const clear = (response: NextResponse) => {
    response.cookies.set(options.accessCookie, "", baseCookie(secure, options.cookiePath, 0));
    response.cookies.set(options.refreshCookie, "", baseCookie(secure, options.cookiePath, 0));
    return response;
  };

  // A valid bearer session means nothing to refresh (manual visit to the URL).
  if (await verifySession(request.cookies.get(options.accessCookie)?.value)) return redirect(next);

  const refresh = await verifySession(request.cookies.get(options.refreshCookie)?.value);
  if (!refresh) return login();

  const apiBase = (process.env.API_URL || "http://localhost:3000").replace(/\/+$/, "");
  interface RefreshResponse {
    token?: string;
    expires_at?: number;
    refresh_token?: string;
    refresh_expires_at?: number;
  }
  let status = 0;
  let data: RefreshResponse | null = null;
  try {
    const response = await fetch(`${apiBase}/auth/refresh`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ refresh_token: refresh.token }),
      cache: "no-store",
      signal: AbortSignal.timeout(8000),
    });
    status = response.status;
    data = (await response.json().catch(() => null)) as RefreshResponse | null;
  } catch {
    return login();
  }

  // Another tab rotated first: its response will set the new cookie. Retry
  // once, then fall back to the login page instead of looping.
  if (status === 409) {
    if (retry) return clear(redirect(options.loginPath));
    const retryUrl = new URL(request.nextUrl.pathname, request.url);
    retryUrl.searchParams.set("next", next);
    retryUrl.searchParams.set("retry", "1");
    return redirect(retryUrl.pathname + retryUrl.search);
  }

  if (status !== 200 || !data?.token || !data.expires_at) {
    return clear(login());
  }

  const out = redirect(next);
  out.cookies.set(
    options.accessCookie,
    await signSession(data.token, data.expires_at),
    baseCookie(secure, options.cookiePath, Math.max(1, Math.floor((data.expires_at - Date.now()) / 1000))),
  );
  if (data.refresh_token && data.refresh_expires_at) {
    out.cookies.set(
      options.refreshCookie,
      await signSession(data.refresh_token, data.refresh_expires_at),
      baseCookie(secure, options.cookiePath, Math.max(1, Math.floor((data.refresh_expires_at - Date.now()) / 1000))),
    );
  }
  return out;
}
