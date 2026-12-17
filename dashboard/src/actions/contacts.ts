"use server";

import { revalidatePath } from "next/cache";

import type { ActionState } from "@/actions/bookings";
import { apiSend } from "@/lib/api";
import { requireSession } from "@/lib/auth";

/** Import contacts from CSV (phone required; name, tags, opt_in and custom columns). */
export async function importContactsAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  await requireSession();

  const businessId = Number(formData.get("businessId"));
  if (!Number.isInteger(businessId) || businessId <= 0) return { error: "Invalid business." };
  const csv = String(formData.get("csv") ?? "").trim();
  if (!csv) return { error: "Paste CSV rows or choose a .csv file." };

  const result = await apiSend<{
    created: number;
    updated: number;
    skipped: number;
    tags_added: number;
    attribute_columns: string[];
    errors?: Array<{ row: number; reason: string }>;
  }>("POST", `/admin/businesses/${businessId}/contacts/import`, { csv });

  if (!result.ok) {
    if (result.notFound) return { error: "CSV import is not available on this API version yet." };
    return { error: result.error };
  }

  revalidatePath("/contacts");
  const { created, updated, skipped, tags_added: tagsAdded, attribute_columns: columns } = result.data;
  const columnNote = columns?.length ? ` Columns: ${columns.join(", ")}.` : "";
  const errorNote = skipped
    ? ` First problem: row ${result.data.errors?.[0]?.row ?? "?"} - ${result.data.errors?.[0]?.reason ?? "skipped"}.`
    : "";
  return {
    ok: true,
    message: `Imported ${created} new and updated ${updated} contacts (${skipped} skipped, ${tagsAdded} tags added).${columnNote}${errorNote}`,
  };
}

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
  const saved = Array.isArray(result.data?.tags) ? result.data.tags : [];
  return {
    ok: true,
    message: saved.length ? `Tags saved: ${saved.join(", ")}.` : "All tags cleared.",
  };
}
