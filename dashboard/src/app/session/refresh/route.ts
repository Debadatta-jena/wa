import type { NextRequest } from "next/server";

import { refreshSession } from "@/lib/refresh";
import { REFRESH_COOKIE, SESSION_COOKIE } from "@/lib/session";

export const dynamic = "force-dynamic";

/** Rotate the tenant session when the bearer cookie expired. */
export async function GET(request: NextRequest) {
  return refreshSession(request, {
    accessCookie: SESSION_COOKIE,
    refreshCookie: REFRESH_COOKIE,
    cookiePath: "/",
    loginPath: "/login",
    defaultNext: "/",
  });
}
