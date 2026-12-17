"use server";

import { redirect } from "next/navigation";

import { createSessionCookie } from "@/lib/auth";
import { postAuth, type AuthSessionResponse } from "@/lib/auth-api";

export interface SignupState {
  error?: string;
}

/**
 * Creates the owner account + first business, or accepts a staff invitation
 * when `invite` is present. The API hashes the password and returns an opaque
 * session token; only that token reaches the cookie.
 */
export async function signupAction(_prev: SignupState, formData: FormData): Promise<SignupState> {
  const invite = String(formData.get("invite") ?? "").trim();
  const email = String(formData.get("email") ?? "").trim();
  const name = String(formData.get("name") ?? "").trim();
  const password = String(formData.get("password") ?? "");
  const businessName = String(formData.get("business_name") ?? "").trim();

  if (password.length < 8) return { error: "Choose a password with at least 8 characters." };
  if (!invite && (!email || !businessName)) {
    return { error: "Enter your email and a name for your business." };
  }

  const result = invite
    ? await postAuth<AuthSessionResponse>("/auth/invitations/accept", { token: invite, password, name })
    : await postAuth<AuthSessionResponse>("/auth/signup", { email, password, name, business_name: businessName });
  if (!result.ok) return { error: result.error };
  if (!result.data.token) return { error: "Unexpected response from the API. Try signing up again." };

  await createSessionCookie(
    result.data.token,
    result.data.expires_at,
    result.data.refresh_token,
    result.data.refresh_expires_at,
  );
  redirect("/");
}
