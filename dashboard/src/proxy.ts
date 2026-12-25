import { NextResponse, type NextRequest } from "next/server";

import {
  OPS_COOKIE,
  OPS_REFRESH_COOKIE,
  REFRESH_COOKIE,
  SESSION_COOKIE,
  verifySession,
} from "@/lib/session";

/**
 * Public paths: the customer chat, the auth pages and the endpoints they call.
 * `/login` is always reachable - redirecting a signed-in-looking cookie away
 * from it would loop when the API session was revoked server-side.
 */
const PUBLIC_PREFIXES = [
  "/_next",
  "/api/health",
  "/api/chat",
  "/favicon.ico",
  "/robots.txt",
  "/chat",
  "/demo",
  "/pricing",
  "/login",
  "/signup",
  "/terms",
  "/privacy",
  "/refund",
  // Rotates the session itself; must stay reachable with an expired bearer.
  "/session/refresh",
];

/**
 * Per-request CSP. Next injects a nonce into its own script tags when the
 * request carries this header, so inline bootstrap scripts run without a
 * blanket 'unsafe-inline'; `strict-dynamic` lets the framework load its chunks.
 * Styles still need 'unsafe-inline' (Tailwind/React inline styles).
 *
 * Cached public pages (ISR/static HTML) cannot carry a per-request nonce - the
 * cached markup would keep an old one - so they get the weaker inline policy.
 * They are public pages with no authenticated data.
 */
function contentSecurityPolicy(nonce: string | null): string {
  const isDev = process.env.NODE_ENV !== "production";
  // No 'strict-dynamic': the pre-paint theme script is an external /theme.js
  // and must stay allowed by 'self' on every page.
  const script = nonce
    ? `'self' 'nonce-${nonce}'${isDev ? " 'unsafe-eval'" : ""}`
    : `'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`;
  return [
    "default-src 'self'",
    `script-src ${script}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "object-src 'none'",
  ].join("; ");
}

/** Public pages that are statically generated or ISR-cached (see build manifest). */
function isCachedPublic(pathname: string): boolean {
  return ["/pricing", "/demo", "/chat", "/_not-found"].some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

export async function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const nonce = isCachedPublic(pathname) ? null : btoa(crypto.randomUUID());
  const csp = contentSecurityPolicy(nonce);

  const requestHeaders = new Headers(request.headers);
  if (nonce) {
    requestHeaders.set("x-nonce", nonce);
    requestHeaders.set("Content-Security-Policy", csp);
  }

  const proceed = () => {
    const response = NextResponse.next({ request: { headers: requestHeaders } });
    response.headers.set("Content-Security-Policy", csp);
    return response;
  };
  const redirect = (url: URL) => {
    const response = NextResponse.redirect(url);
    response.headers.set("Content-Security-Policy", csp);
    return response;
  };

  // The operator console is a separate product with its own cookie and login;
  // a tenant session must never satisfy it (and vice versa).
  if (pathname === "/ops" || pathname.startsWith("/ops/")) {
    if (
      pathname === "/ops/login" ||
      pathname.startsWith("/ops/login/") ||
      pathname === "/ops/session/refresh"
    ) {
      return proceed();
    }
    let opsSession = null;
    try {
      opsSession = await verifySession(request.cookies.get(OPS_COOKIE)?.value);
    } catch {
      opsSession = null;
    }
    if (!opsSession) {
      // The bearer expired but a refresh token survives: rotate silently.
      if (request.cookies.get(OPS_REFRESH_COOKIE)?.value) {
        const refreshUrl = new URL("/ops/session/refresh", request.url);
        refreshUrl.searchParams.set("next", `${pathname}${search}`);
        return redirect(refreshUrl);
      }
      const loginUrl = new URL("/ops/login", request.url);
      loginUrl.searchParams.set("next", `${pathname}${search}`);
      return redirect(loginUrl);
    }
    return proceed();
  }

  if (PUBLIC_PREFIXES.some((prefix) => pathname.startsWith(prefix))) {
    return proceed();
  }

  const token = request.cookies.get(SESSION_COOKIE)?.value;
  let session = null;
  try {
    session = await verifySession(token);
  } catch {
    // In production a missing/short DASHBOARD_SECRET makes signing throw. Never
    // crash the whole app: send people to /login, where the page explains
    // exactly which variable to configure.
    session = null;
  }

  if (!session) {
    // Same idea for tenant sessions: rotate with the refresh token if present.
    if (request.cookies.get(REFRESH_COOKIE)?.value) {
      const refreshUrl = new URL("/session/refresh", request.url);
      refreshUrl.searchParams.set("next", `${pathname}${search}`);
      return redirect(refreshUrl);
    }
    const loginUrl = new URL("/login", request.url);
    loginUrl.searchParams.set("next", `${pathname}${search}`);
    return redirect(loginUrl);
  }

  return proceed();
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
