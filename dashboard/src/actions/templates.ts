"use server";

import { revalidatePath } from "next/cache";

import type { ActionState } from "@/actions/bookings";
import { apiSend } from "@/lib/api";
import { requireSession } from "@/lib/auth";

/** Parse button lines: "QUICK_REPLY | Book now", "URL | Open | https://...", "PHONE_NUMBER | Call | +91...". */
function parseButtons(raw: string) {
  const buttons: Array<Record<string, string>> = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.split("|").map((part) => part.trim());
    const type = (parts[0] || "QUICK_REPLY").toUpperCase();
    if (type === "URL") {
      buttons.push({ type, text: parts[1] ?? "", url: parts[2] ?? "" });
    } else if (type === "PHONE_NUMBER") {
      buttons.push({ type, text: parts[1] ?? "", phone_number: parts[2] ?? "" });
    } else {
      buttons.push({ type: "QUICK_REPLY", text: parts[1] ?? parts[0] ?? "" });
    }
  }
  return buttons;
}

function splitLines(raw: string) {
  return raw
    .split(/\r?\n/)
    .map((value) => value.trim())
    .filter(Boolean);
}

export async function createTemplateAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  await requireSession();
  const businessId = Number(formData.get("businessId"));
  if (!Number.isInteger(businessId) || businessId <= 0) return { error: "Invalid business." };

  const payload = {
    name: String(formData.get("name") ?? "").trim(),
    language: String(formData.get("language") ?? "en_US").trim() || "en_US",
    category: String(formData.get("category") ?? "MARKETING").trim(),
    header: String(formData.get("header") ?? "").trim(),
    body: String(formData.get("body") ?? "").trim(),
    footer: String(formData.get("footer") ?? "").trim(),
    buttons: parseButtons(String(formData.get("buttons") ?? "")),
    examples: splitLines(String(formData.get("examples") ?? "")),
  };
  if (!payload.name) return { error: "Enter a lowercase template name." };
  if (!payload.body) return { error: "Enter the message body." };

  const result = await apiSend<{ id: number }>(
    "POST",
    `/admin/businesses/${businessId}/templates`,
    payload,
  );
  if (!result.ok) {
    if (result.notFound) return { error: "Template studio is not available on this API version yet." };
    return { error: result.error };
  }
  revalidatePath("/templates");
  revalidatePath("/broadcasts");
  return { ok: true, message: "Draft saved. Submit it to Meta for approval when ready." };
}

export async function submitTemplateAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  await requireSession();
  const businessId = Number(formData.get("businessId"));
  const id = Number(formData.get("id"));
  if (!Number.isInteger(businessId) || businessId <= 0 || !Number.isInteger(id) || id <= 0) {
    return { error: "Invalid template." };
  }
  const result = await apiSend<{ status?: string; simulated?: boolean }>(
    "POST",
    `/admin/businesses/${businessId}/templates/${id}/submit`,
  );
  if (!result.ok) return { error: result.error };
  revalidatePath("/templates");
  revalidatePath("/broadcasts");
  return {
    ok: true,
    message: result.data.simulated
      ? "Submitted in local mode: status is pending until Meta credentials are configured."
      : "Submitted to Meta. Approval status updates automatically.",
  };
}

export async function syncTemplatesForBusinessAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  await requireSession();
  const businessId = Number(formData.get("businessId"));
  if (!Number.isInteger(businessId) || businessId <= 0) return { error: "Invalid business." };
  const result = await apiSend<{ updated: number; simulated?: boolean }>(
    "POST",
    `/admin/businesses/${businessId}/templates/sync`,
  );
  if (!result.ok) return { error: result.error };
  revalidatePath("/templates");
  return {
    ok: true,
    message: result.data.simulated
      ? "No Meta WABA credentials configured; nothing to sync in local mode."
      : `Synced ${result.data.updated} template${result.data.updated === 1 ? "" : "s"} from Meta.`,
  };
}

export async function deleteTemplateAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  await requireSession();
  const businessId = Number(formData.get("businessId"));
  const id = Number(formData.get("id"));
  if (!Number.isInteger(businessId) || businessId <= 0 || !Number.isInteger(id) || id <= 0) {
    return { error: "Invalid template." };
  }
  const result = await apiSend<{ deleted: number }>(
    "DELETE",
    `/admin/businesses/${businessId}/templates/${id}`,
  );
  if (!result.ok) return { error: result.error };
  revalidatePath("/templates");
  revalidatePath("/broadcasts");
  return { ok: true, message: "Draft deleted." };
}
