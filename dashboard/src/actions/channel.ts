"use server";

import { revalidatePath } from "next/cache";

import { apiSend } from "@/lib/api";
import { requireSession } from "@/lib/auth";
import type { ChannelStatus, ChannelTestResult } from "@/lib/types";

export interface ChannelState {
  ok?: boolean;
  error?: string;
  message?: string;
  details?: string[];
  test?: ChannelTestResult | null;
}

function businessIdFrom(formData: FormData): number | null {
  const id = Number(formData.get("businessId"));
  return Number.isInteger(id) && id > 0 ? id : null;
}

function describeFailure(status: number, error: string, notFound: boolean, details?: string[]): ChannelState {
  if (notFound) return { error: "This business no longer exists.", details };
  if (status === 403) return { error: "Only a business owner can manage the WhatsApp channel.", details };
  if (status === 409) return { error: error || "That phone number id is already connected to another business.", details };
  return { error: error || "The channel request failed.", details };
}

/**
 * Save per-tenant Meta credentials. Secret inputs are write-only: leaving a
 * secret field blank keeps the stored value, typing a new value replaces it,
 * and the matching "clear" checkbox removes it.
 */
export async function saveChannelAction(
  _prev: ChannelState,
  formData: FormData,
): Promise<ChannelState> {
  await requireSession();
  const id = businessIdFrom(formData);
  if (!id) return { error: "Invalid business id." };

  const payload: Record<string, unknown> = {};

  const phoneNumberId = String(formData.get("phone_number_id") ?? "").trim();
  if (phoneNumberId) payload.phone_number_id = phoneNumberId;

  if (formData.get("clear_waba_id") === "on") {
    payload.wa_waba_id = null;
  } else {
    const wabaId = String(formData.get("wa_waba_id") ?? "").trim();
    if (wabaId) payload.wa_waba_id = wabaId;
  }

  const secretFields = [
    ["wa_token", "clear_wa_token"],
    ["app_secret", "clear_app_secret"],
    ["webhook_verify_token", "clear_webhook_verify_token"],
  ] as const;
  for (const [field, clearField] of secretFields) {
    if (formData.get(clearField) === "on") {
      payload[field] = null;
    } else {
      const value = String(formData.get(field) ?? "").trim();
      if (value) payload[field] = value;
    }
  }

  if (!Object.keys(payload).length) {
    return { error: "Nothing to save. Enter a value or tick a clear checkbox." };
  }

  const result = await apiSend<ChannelStatus>("PUT", `/admin/businesses/${id}/channel`, payload);
  if (!result.ok) return describeFailure(result.status, result.error, result.notFound, result.details);

  revalidatePath("/channels");
  revalidatePath("/", "layout");
  return { ok: true, message: "Channel settings saved. Secrets are encrypted at rest." };
}

export async function testChannelAction(
  _prev: ChannelState,
  formData: FormData,
): Promise<ChannelState> {
  await requireSession();
  const id = businessIdFrom(formData);
  if (!id) return { error: "Invalid business id." };

  const result = await apiSend<ChannelTestResult>("POST", `/admin/businesses/${id}/channel/test`, {});
  if (!result.ok) {
    if (result.status === 502) return { error: result.error || "Meta rejected the credentials." };
    return describeFailure(result.status, result.error, result.notFound, result.details);
  }
  return { ok: true, test: result.data, message: "Meta accepted the credentials." };
}

export async function subscribeChannelAction(
  _prev: ChannelState,
  formData: FormData,
): Promise<ChannelState> {
  await requireSession();
  const id = businessIdFrom(formData);
  if (!id) return { error: "Invalid business id." };

  const result = await apiSend<{ ok: boolean; success?: boolean }>(
    "POST",
    `/admin/businesses/${id}/channel/subscribe`,
    {},
  );
  if (!result.ok) {
    if (result.status === 502) return { error: result.error || "Meta rejected the app subscription." };
    return describeFailure(result.status, result.error, result.notFound, result.details);
  }
  revalidatePath("/channels");
  return { ok: true, message: "The platform app is subscribed to this WhatsApp Business Account." };
}
