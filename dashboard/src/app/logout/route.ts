import { NextResponse, type NextRequest } from "next/server";

import { secureCookies } from "@/lib/auth";
import { REFRESH_COOKIE, SESSION_COOKIE, verifySession } from "@/lib/session";

/**
 * Clear the local cookie and (when possible) revoke the session token at the
 * API so a copied cookie cannot be replayed after sign-out.
 */
export async function POST(request: NextRequest) {
  const token = request.cookies.get(SESSION_COOKIE)?.value;
  if (token) {
    try {
      const payload = await verifySession(token);
      if (payload) {
        await fetch(`${(process.env.API_URL || "http://localhost:3000").replace(/\/+$/, "")}/auth/logout`, {
          method: "POST",
          headers: { authorization: `Bearer ${payload.token}` },
          signal: AbortSignal.timeout(4000),
        });
      }
    } catch {
      // Sign-out must always succeed locally, even when the API is down.
    }
  }

  const response = NextResponse.redirect(new URL("/login", request.url), { status: 303 });
  response.cookies.set(SESSION_COOKIE, "", {
    httpOnly: true,
    sameSite: "lax",
    secure: await secureCookies(),
    path: "/",
    maxAge: 0,
  });
  response.cookies.set(REFRESH_COOKIE, "", {
    httpOnly: true,
    sameSite: "lax",
    secure: await secureCookies(),
    path: "/",
    maxAge: 0,
  });
  response.cookies.set("bid", "", { path: "/", maxAge: 0 });
  return response;
}
