"use server";

import { revalidatePath } from "next/cache";

import type { ActionState } from "@/actions/bookings";
import { apiSend } from "@/lib/api";
import { requireSession } from "@/lib/auth";

/**
 * Create a campaign: one approved template fanned out through the durable
 * outbox. The API filters opted-out contacts again at send time.
 */
export async function createBroadcastAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  await requireSession();

  const businessId = Number(formData.get("businessId"));
  if (!Number.isInteger(businessId) || businessId <= 0) {
    return { error: "Invalid business." };
  }

  const name = String(formData.get("name") ?? "").trim();
  const scheduledRaw = String(formData.get("scheduledAt") ?? "").trim();
  let scheduledAt: string | undefined;
  if (scheduledRaw) {
    const when = new Date(scheduledRaw);
    if (Number.isNaN(when.getTime())) return { error: "Enter a valid send time." };
    if (when.getTime() <= Date.now()) return { error: "The scheduled time must be in the future." };
    scheduledAt = when.toISOString();
  }
  const templateName = String(formData.get("templateName") ?? "").trim();
  const language = String(formData.get("templateLanguage") ?? "").trim() || "en_US";
  const mode = String(formData.get("audienceMode") ?? "audience");
  const params = String(formData.get("templateParams") ?? "")
    .split(/\r?\n/)
    .map((value) => value.trim())
    .filter(Boolean);
  const phones = String(formData.get("phones") ?? "")
    .split(/[\r\n,]+/)
    .map((value) => value.trim())
    .filter(Boolean);
  const segment = String(formData.get("segment") ?? "").trim();
  const tags = formData
    .getAll("tags")
    .map((value) => String(value).trim())
    .filter(Boolean);

  if (!templateName) return { error: "Enter the approved template name." };
  if (params.length > 10) return { error: "A template takes at most 10 parameters." };
  if (mode === "phones" && phones.length > 5000) {
    return { error: "Send to at most 5000 numbers per campaign." };
  }
  if (mode === "phones" && !phones.length) {
    return { error: "Enter at least one phone number, or choose the full audience." };
  }
  if (mode === "tags" && !tags.length) {
    return { error: "Select at least one tag for this campaign." };
  }
  if (mode === "segment" && !segment) {
    return { error: "Choose a segment for this campaign." };
  }

  const payload: Record<string, unknown> = {
    template: { name: templateName, language, params },
    ...(name ? { name } : {}),
    ...(mode === "phones" && phones.length ? { phones } : {}),
    ...(mode === "tags" ? { tags } : {}),
    ...(mode === "segment" ? { segment } : {}),
    ...(scheduledAt ? { scheduled_at: scheduledAt } : {}),
  };

  const result = await apiSend<{ id: number; total: number; scheduled_at?: number | null }>(
    "POST",
    `/admin/businesses/${businessId}/broadcasts`,
    payload,
  );

  if (!result.ok) {
    if (result.notFound) {
      return {
        error:
          "Broadcasts are not available on this API version yet — deploy the latest booking bot server.",
      };
    }
    return { error: result.error };
  }

  revalidatePath("/broadcasts");
  revalidatePath("/");
  const scheduled =
    typeof result.data.scheduled_at === "number" && result.data.scheduled_at > Date.now();
  return {
    ok: true,
    message: scheduled
      ? `Campaign scheduled for ${result.data.total} recipient${result.data.total === 1 ? "" : "s"}.`
      : `Campaign queued for ${result.data.total} recipient${result.data.total === 1 ? "" : "s"} - sending in the background.`,
  };
}

export async function cancelBroadcastAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  await requireSession();

  const businessId = Number(formData.get("businessId"));
  const id = Number(formData.get("id"));
  if (!Number.isInteger(businessId) || businessId <= 0 || !Number.isInteger(id) || id <= 0) {
    return { error: "Invalid campaign." };
  }

  const result = await apiSend<{ status?: string }>(
    "POST",
    `/admin/businesses/${businessId}/broadcasts/${id}/cancel`,
  );

  if (!result.ok) {
    if (result.notFound) return { error: "That campaign no longer exists. Refresh the page." };
    return { error: result.error };
  }

  revalidatePath("/broadcasts");
  revalidatePath("/outbox");
  return { ok: true, message: "Campaign cancelled. Sends already handed to WhatsApp cannot be recalled." };
}
