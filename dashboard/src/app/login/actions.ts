"use server";

import { redirect } from "next/navigation";

import { createSessionCookie, safeNext } from "@/lib/auth";
import { postAuth, type AuthSessionResponse } from "@/lib/auth-api";
import { hasStrongSecret } from "@/lib/session";

export interface LoginState {
  error?: string;
}

export async function loginAction(_prev: LoginState, formData: FormData): Promise<LoginState> {
  if (process.env.NODE_ENV === "production" && !hasStrongSecret()) {
    return {
      error:
        "DASHBOARD_SECRET is not configured on the dashboard server. Set it to a random string of at least 16 characters before signing in.",
    };
  }

  const email = String(formData.get("email") ?? "").trim();
  const password = String(formData.get("password") ?? "");
  const next = safeNext(formData.get("next"));
  if (!email || !password) return { error: "Enter your email and password." };

  const result = await postAuth<AuthSessionResponse>("/auth/login", { email, password });
  if (!result.ok) return { error: result.error };

  await createSessionCookie(result.data.token, result.data.expires_at);
  redirect(next);
}
