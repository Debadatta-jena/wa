"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";

import { apiBase } from "@/lib/api";
import { postAuth, type AuthSessionResponse } from "@/lib/auth-api";
import {
  createOpsSessionCookie,
  destroyOpsSessionCookie,
  isPlatformOperator,
  OPS_HOME,
} from "@/lib/ops-auth";
import { hasStrongSecret, OPS_COOKIE, verifySession } from "@/lib/session";

export interface OpsLoginState {
  error?: string;
}

/** Only same-origin /ops paths are valid post-login destinations. */
function safeOpsNext(value: unknown): string {
  const next = typeof value === "string" ? value : "";
  if (!next.startsWith("/ops") || next.startsWith("//") || next.startsWith("/\\")) return OPS_HOME;
  return next;
}

export async function opsLoginAction(_prev: OpsLoginState, formData: FormData): Promise<OpsLoginState> {
  if (process.env.NODE_ENV === "production" && !hasStrongSecret()) {
    return {
      error:
        "DASHBOARD_SECRET is not configured on the dashboard server. Set it to a random string of at least 16 characters before signing in.",
    };
  }

  const email = String(formData.get("email") ?? "").trim();
  const password = String(formData.get("password") ?? "");
  const next = safeOpsNext(formData.get("next"));
  if (!email || !password) return { error: "Enter your email and password." };

  const result = await postAuth<AuthSessionResponse>("/auth/login", { email, password });
  if (!result.ok) return { error: result.error };

  // Authenticated, but only allow-listed operator emails get a console cookie.
  if (!isPlatformOperator(result.data.user?.email ?? email)) {
    return { error: "This account is not a platform operator." };
  }

  await createOpsSessionCookie(result.data.token, result.data.expires_at);
  redirect(next);
}

export async function opsLogoutAction(): Promise<void> {
  // Revoke the API session too, so a copied cookie cannot be replayed.
  const store = await cookies();
  const payload = await verifySession(store.get(OPS_COOKIE)?.value);
  if (payload) {
    try {
      await fetch(`${apiBase()}/auth/logout`, {
        method: "POST",
        headers: { authorization: `Bearer ${payload.token}` },
        signal: AbortSignal.timeout(4000),
      });
    } catch {
      // Signing out locally must succeed even when the API is down.
    }
  }
  await destroyOpsSessionCookie();
  redirect("/ops/login");
}
