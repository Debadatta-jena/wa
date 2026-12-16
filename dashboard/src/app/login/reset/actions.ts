"use server";

import { redirect } from "next/navigation";

import { postAuth } from "@/lib/auth-api";

export interface ResetState {
  error?: string;
  message?: string;
  devLink?: string;
}

export async function requestResetAction(_prev: ResetState, formData: FormData): Promise<ResetState> {
  const email = String(formData.get("email") ?? "").trim();
  if (!email) return { error: "Enter the email you signed up with." };

  const result = await postAuth<{ message?: string; dev_link?: string }>(
    "/auth/password/reset-request",
    { email },
  );
  if (!result.ok) return { error: result.error };
  return {
    message: result.data.message ?? "If that email has an account, a reset link has been sent.",
    devLink: typeof result.data.dev_link === "string" ? result.data.dev_link : undefined,
  };
}

export async function resetPasswordAction(_prev: ResetState, formData: FormData): Promise<ResetState> {
  const token = String(formData.get("token") ?? "").trim();
  const password = String(formData.get("password") ?? "");
  const confirm = String(formData.get("confirm") ?? "");
  if (!token) return { error: "This reset link is incomplete. Request a new one." };
  if (password.length < 8) return { error: "Choose a password with at least 8 characters." };
  if (password !== confirm) return { error: "The two passwords do not match." };

  const result = await postAuth("/auth/password/reset", { token, password });
  if (!result.ok) return { error: result.error };
  redirect("/login?reset=1");
}
