"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { apiSend } from "@/lib/api";
import { requireSession } from "@/lib/auth";

export interface BillingState {
  error?: string;
  message?: string;
}

export async function startCheckoutAction(_prev: BillingState, formData: FormData): Promise<BillingState> {
  await requireSession();
  const businessId = Number(formData.get("businessId"));
  if (!Number.isInteger(businessId) || businessId <= 0) return { error: "Invalid business id." };

  const header = await headers();
  // The configured public URL wins over the browser's Origin header.
  const origin = process.env.PUBLIC_APP_URL || header.get("origin") || "http://localhost:3100";
  const plan = String(formData.get("plan") ?? "").trim();

  const result = await apiSend<{ url?: string }>("POST", `/admin/businesses/${businessId}/billing/checkout`, {
    origin,
    ...(plan ? { plan } : {}),
  });
  if (!result.ok) {
    if (result.status === 503) {
      return { error: "Billing is not configured on this server yet (Stripe keys are missing)." };
    }
    if (result.status === 403) return { error: "Only an owner can manage billing." };
    return { error: result.error };
  }
  if (!result.data?.url) return { error: "The payment provider did not return a checkout URL." };
  redirect(result.data.url);
}

export async function openPortalAction(_prev: BillingState, formData: FormData): Promise<BillingState> {
  await requireSession();
  const businessId = Number(formData.get("businessId"));
  if (!Number.isInteger(businessId) || businessId <= 0) return { error: "Invalid business id." };

  const header = await headers();
  const origin = process.env.PUBLIC_APP_URL || header.get("origin") || "http://localhost:3100";

  const result = await apiSend<{ url?: string }>(
    "POST",
    `/admin/businesses/${businessId}/billing/portal`,
    { origin },
  );
  if (!result.ok) {
    if (result.status === 503) {
      return { error: "Billing is not configured on this server yet (Stripe keys are missing)." };
    }
    if (result.status === 400) return { error: "Start a subscription first to manage payment details." };
    if (result.status === 403) return { error: "Only an owner can manage billing." };
    return { error: result.error };
  }
  if (!result.data?.url) return { error: "Stripe did not return a billing portal URL." };
  redirect(result.data.url);
}
