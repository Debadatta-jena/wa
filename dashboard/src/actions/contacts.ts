"use server";

import { revalidatePath } from "next/cache";

import type { ActionState } from "@/actions/bookings";
import { apiSend } from "@/lib/api";
import { requireSession } from "@/lib/auth";

/** Replace all segmentation tags on one contact. */
export async function setContactTagsAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  await requireSession();

  const businessId = Number(formData.get("businessId"));
  const phone = String(formData.get("phone") ?? "").trim();
  if (!Number.isInteger(businessId) || businessId <= 0 || !phone) {
    return { error: "Invalid contact." };
  }

  const tags = String(formData.get("tags") ?? "")
    .split(/[\r\n,]+/)
    .map((value) => value.trim())
    .filter(Boolean);

  if (tags.length > 20) return { error: "A contact can have at most 20 tags." };

  const result = await apiSend<{ tags?: string[] }>(
    "PUT",
    `/admin/businesses/${businessId}/contacts/${encodeURIComponent(phone)}/tags`,
    { tags },
  );

  if (!result.ok) {
    if (result.notFound) {
      return { error: "Tagging is not available on this API version yet." };
    }
    return { error: result.error };
  }

  revalidatePath("/contacts");
  revalidatePath("/broadcasts");
  const saved = Array.isArray(result.data?.tags) ? result.data.tags : [];
  return {
    ok: true,
    message: saved.length ? `Tags saved: ${saved.join(", ")}.` : "All tags cleared.",
  };
}
