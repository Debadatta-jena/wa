"use server";

import { redirect } from "next/navigation";

import { createSessionCookie, safeNext } from "@/lib/auth";
import { postAuth, type AuthSessionResponse } from "@/lib/auth-api";
import { hasStrongSecret } from "@/lib/session";

export interface LoginState {
  error?: string;
  /** Set when the password was correct and the account requires a second factor. */
  stage?: "mfa";
  challenge?: string;
  next?: string;
}

export async function loginAction(_prev: LoginState, formData: FormData): Promise<LoginState> {
  if (process.env.NODE_ENV === "production" && !hasStrongSecret()) {
    return {
      error:
        "DASHBOARD_SECRET is not configured on the dashboard server. Set it to a random string of at least 16 characters before signing in.",
    };
  }

  const next = safeNext(formData.get("next"));

  // Step 2: exchange the short-lived challenge + TOTP/recovery code for a session.
  if (String(formData.get("intent") ?? "") === "verify") {
    const challenge = String(formData.get("challenge") ?? "");
    const code = String(formData.get("code") ?? "").trim();
    if (!challenge) return { error: "Sign in again to request a new code." };
    if (!code) return { error: "Enter the 6-digit authenticator code or a recovery code.", stage: "mfa", challenge, next };

    const verified = await postAuth<AuthSessionResponse>("/auth/2fa/verify", { challenge, code });
    if (!verified.ok) {
      // Invalid codes keep the challenge usable (attempt-limited); expired or
      // locked challenges send the user back to the password step.
      if (verified.status === 401 && !/challenge/i.test(verified.error)) {
        return { error: verified.error, stage: "mfa", challenge, next };
      }
      return { error: verified.error };
    }
    if (!verified.data.token) return { error: "Unexpected response from the API. Try signing in again." };
    await createSessionCookie(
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

  if (result.data.two_factor_required) {
    if (!result.data.challenge) return { error: "Unexpected response from the API. Try signing in again." };
    return { stage: "mfa", challenge: result.data.challenge, next };
  }
  if (!result.data.token) return { error: "Unexpected response from the API. Try signing in again." };

  await createSessionCookie(
    result.data.token,
    result.data.expires_at,
    result.data.refresh_token,
    result.data.refresh_expires_at,
  );
  redirect(next);
}
