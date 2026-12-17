import { NextResponse, type NextRequest } from "next/server";

import { OPS_COOKIE, SESSION_COOKIE, verifySession } from "@/lib/session";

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
];

export async function middleware(request: NextRequest) {
  const { pathname, search } = request.nextUrl;

  // The operator console is a separate product with its own cookie and login;
  // a tenant session must never satisfy it (and vice versa).
  if (pathname === "/ops" || pathname.startsWith("/ops/")) {
    if (pathname === "/ops/login" || pathname.startsWith("/ops/login/")) {
      return NextResponse.next();
    }
    let opsSession = null;
    try {
      opsSession = await verifySession(request.cookies.get(OPS_COOKIE)?.value);
    } catch {
      opsSession = null;
    }
    if (!opsSession) {
      const loginUrl = new URL("/ops/login", request.url);
      loginUrl.searchParams.set("next", `${pathname}${search}`);
      return NextResponse.redirect(loginUrl);
    }
    return NextResponse.next();
  }

  if (PUBLIC_PREFIXES.some((prefix) => pathname.startsWith(prefix))) {
    return NextResponse.next();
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
    const loginUrl = new URL("/login", request.url);
    loginUrl.searchParams.set("next", `${pathname}${search}`);
    return NextResponse.redirect(loginUrl);
  }

  return NextResponse.next();
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
