"use server";

import { revalidatePath } from "next/cache";

import type { ActionState } from "@/actions/bookings";
import { apiSend } from "@/lib/api";
import { requireSession } from "@/lib/auth";

/**
 * Staff message from the conversations page. The API enforces opt-out, the
 * 24-hour window (text/media) and template validation; every send is persisted
 * and delivered through the durable outbox.
 */
export async function sendReplyAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  await requireSession();

  const businessId = Number(formData.get("businessId"));
  const phone = String(formData.get("phone") ?? "").trim();
  const mode = String(formData.get("mode") ?? "text");

  if (!Number.isInteger(businessId) || businessId <= 0 || !phone) {
    return { error: "Invalid conversation." };
  }

  const payload: Record<string, unknown> = { to: phone };
  let label = "Reply";

  if (mode === "template") {
    const name = String(formData.get("templateName") ?? "").trim();
    const language = String(formData.get("templateLanguage") ?? "").trim() || "en_US";
    const params = String(formData.get("templateParams") ?? "")
      .split(/\r?\n/)
      .map((value) => value.trim())
      .filter(Boolean);

    if (!name) return { error: "Enter the approved template name." };
    if (params.length > 10) return { error: "A template takes at most 10 parameters." };

    payload.template = { name, language, params };
    label = "Template";
  } else if (mode === "media") {
    const type = String(formData.get("mediaType") ?? "").trim();
    const link = String(formData.get("mediaLink") ?? "").trim();
    const caption = String(formData.get("mediaCaption") ?? "").trim();

    if (!link) return { error: "Paste a public link for the media." };
    payload.media = { type, link, ...(caption ? { caption } : {}) };
    label = "Media";
  } else {
    const body = String(formData.get("body") ?? "").trim();
    if (!body) return { error: "Write a message first." };
    if (body.length > 4096) return { error: "Message must be 4096 characters or fewer." };
    payload.body = body;
  }

  const result = await apiSend<{ id?: number; jobId?: number; status?: string; kind?: string }>(
    "POST",
    `/admin/businesses/${businessId}/messages`,
    payload,
  );

  if (!result.ok) {
    if (result.notFound) {
      return {
        error:
          "Sending from the dashboard is not available yet — the API does not expose this endpoint.",
      };
    }
    return { error: result.error };
  }

  revalidatePath("/conversations");
  revalidatePath("/");
  return { ok: true, message: `${label} queued — it will send in the background.` };
}

/** Hand the conversation back to the bot immediately. */
export async function resumeBotAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  await requireSession();

  const businessId = Number(formData.get("businessId"));
  const phone = String(formData.get("phone") ?? "").trim();
  if (!Number.isInteger(businessId) || businessId <= 0 || !phone) {
    return { error: "Invalid conversation." };
  }

  const result = await apiSend<{ automation_paused_until?: number | null }>(
    "POST",
    `/admin/businesses/${businessId}/contacts/${encodeURIComponent(phone)}/resume-bot`,
  );

  if (!result.ok) {
    if (result.notFound) {
      return { error: "Handing back to the bot is not available yet on this API version." };
    }
    return { error: result.error };
  }

  revalidatePath("/conversations");
  return { ok: true, message: "The bot will reply again." };
}
