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
  stage?: "mfa";
  challenge?: string;
  next?: string;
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

  const next = safeOpsNext(formData.get("next"));

  if (String(formData.get("intent") ?? "") === "verify") {
    const challenge = String(formData.get("challenge") ?? "");
    const code = String(formData.get("code") ?? "").trim();
    if (!challenge) return { error: "Sign in again to request a new code." };
    if (!code) return { error: "Enter the 6-digit authenticator code or a recovery code.", stage: "mfa", challenge, next };
    const verified = await postAuth<AuthSessionResponse>("/auth/2fa/verify", { challenge, code });
    if (!verified.ok) {
      if (verified.status === 401 && !/challenge/i.test(verified.error)) {
        return { error: verified.error, stage: "mfa", challenge, next };
      }
      return { error: verified.error };
    }
    if (!verified.data.token) return { error: "Unexpected response from the API. Try signing in again." };
    if (!isPlatformOperator(verified.data.user?.email ?? "")) {
      return { error: "This account is not a platform operator." };
    }
    await createOpsSessionCookie(
      verified.data.token,
      verified.data.expires_at,
      verified.data.refresh_token,
      verified.data.refresh_expires_at,
    );
    redirect(next);
  }

  const email = String(formData.get("email") ?? "").trim();
  const password = String(formData.get("password") ?? "");
  if (!email || !password) return { error: "Enter your email and password." };

  const result = await postAuth<AuthSessionResponse>("/auth/login", { email, password });
  if (!result.ok) return { error: result.error };

  // Authenticated, but only allow-listed operator emails get a console cookie.
  // Always trust the account the API authenticated, never the typed email.
  const authenticatedEmail = result.data.user?.email;
  if (!authenticatedEmail || !isPlatformOperator(authenticatedEmail)) {
    return { error: "This account is not a platform operator." };
  }

  if (result.data.two_factor_required) {
    if (!result.data.challenge) return { error: "Unexpected response from the API. Try signing in again." };
    return { stage: "mfa", challenge: result.data.challenge, next };
  }
  if (!result.data.token) return { error: "Unexpected response from the API. Try signing in again." };

  await createOpsSessionCookie(
    result.data.token,
    result.data.expires_at,
    result.data.refresh_token,
    result.data.refresh_expires_at,
  );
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
