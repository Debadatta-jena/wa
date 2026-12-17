"use server";

import { revalidatePath } from "next/cache";

import { apiSend } from "@/lib/api";
import { requireSession } from "@/lib/auth";

export interface TwoFactorState {
  error?: string;
  ok?: string;
  step?: "setup" | "codes";
  secret?: string;
  otpauth_url?: string;
  recovery_codes?: string[];
}

/**
 * Two-factor management for the signed-in user. The recovery codes and TOTP
 * secret only travel through this server action response (never stored in the
 * browser or exposed by read endpoints).
 */
export async function twoFactorAction(_prev: TwoFactorState, formData: FormData): Promise<TwoFactorState> {
  await requireSession();
  const intent = String(formData.get("intent") ?? "");
  const code = String(formData.get("code") ?? "").trim();

  if (intent === "setup") {
    const result = await apiSend<{ secret: string; otpauth_url: string }>("POST", "/auth/2fa/setup", {});
    if (!result.ok) return { error: result.error };
    return { step: "setup", secret: result.data.secret, otpauth_url: result.data.otpauth_url };
  }

  if (intent === "enable") {
    if (!code) return { error: "Enter the 6-digit code from your authenticator app." };
    const result = await apiSend<{ recovery_codes: string[] }>("POST", "/auth/2fa/enable", { code });
    if (!result.ok) return { error: result.error };
    revalidatePath("/settings");
    return {
      ok: "Two-factor authentication is on. Save these recovery codes somewhere safe.",
      step: "codes",
      recovery_codes: result.data.recovery_codes,
    };
  }

  if (intent === "disable") {
    if (!code) return { error: "Enter an authenticator code or a recovery code to disable 2FA." };
    const result = await apiSend("POST", "/auth/2fa/disable", { code });
    if (!result.ok) return { error: result.error };
    revalidatePath("/settings");
    return { ok: "Two-factor authentication is off." };
  }

  if (intent === "regenerate") {
    if (!code) return { error: "Enter an authenticator code or a recovery code to generate new codes." };
    const result = await apiSend<{ recovery_codes: string[] }>("POST", "/auth/2fa/recovery-codes", { code });
    if (!result.ok) return { error: result.error };
    revalidatePath("/settings");
    return {
      ok: "New recovery codes generated. Previous codes no longer work.",
      step: "codes",
      recovery_codes: result.data.recovery_codes,
    };
  }

  return { error: "Unknown action." };
}
