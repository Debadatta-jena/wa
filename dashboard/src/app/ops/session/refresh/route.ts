import type { NextRequest } from "next/server";

import { refreshSession } from "@/lib/refresh";
import { OPS_COOKIE, OPS_REFRESH_COOKIE } from "@/lib/session";

export const dynamic = "force-dynamic";

/** Rotate the operator console session when the bearer cookie expired. */
export async function GET(request: NextRequest) {
  return refreshSession(request, {
    accessCookie: OPS_COOKIE,
    refreshCookie: OPS_REFRESH_COOKIE,
    cookiePath: "/ops",
    loginPath: "/ops/login",
    defaultNext: "/ops",
    nextPrefix: "/ops",
  });
}
