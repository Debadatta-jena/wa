"use server";

import { revalidatePath } from "next/cache";

import { apiSend } from "@/lib/api";
import { requireSession } from "@/lib/auth";

export interface ActionState {
  ok?: boolean;
  error?: string;
  message?: string;
}

function positiveId(value: FormDataEntryValue | null): number | null {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
}

export async function cancelBookingAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  await requireSession();
  const id = positiveId(formData.get("id"));
  if (!id) return { error: "Invalid booking id." };

  const result = await apiSend<{ cancelled?: unknown }>("POST", `/admin/bookings/${id}/cancel`);
  if (!result.ok) {
    if (result.notFound) {
      return {
        error:
          "Cancelling from the dashboard is not available yet — the API does not expose this endpoint. Cancel through the bot for now.",
      };
    }
    return { error: result.error };
  }

  revalidatePath("/bookings");
  revalidatePath("/");
  return { ok: true, message: "Booking cancelled." };
}

export async function retryOutboxAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireSession();
  const id = positiveId(formData.get("id"));
  if (!id) return { error: "Invalid outbox job id." };

  const result = await apiSend<{ retried?: unknown }>("POST", `/admin/outbox/${id}/retry`);
  if (!result.ok) {
    if (result.notFound) {
      return { error: "This job is no longer dead, or it no longer exists. Refresh the page." };
    }
    return { error: result.error };
  }

  revalidatePath("/outbox");
  revalidatePath("/");
  return { ok: true, message: "Job requeued." };
}

export async function setContactOptOutAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  await requireSession();
  const businessId = positiveId(formData.get("businessId"));
  const phone = String(formData.get("phone") ?? "").trim();
  const optedOut = formData.get("opted_out") === "true";
  if (!businessId || !phone) return { error: "Invalid contact." };

  const result = await apiSend<{ updated?: unknown }>(
    "POST",
    `/admin/businesses/${businessId}/contacts/${encodeURIComponent(phone)}/opt-out`,
    { opted_out: optedOut },
  );
  if (!result.ok) {
    if (result.notFound) {
      return {
        error:
          "Contact management is not available yet — the API does not expose this endpoint. Manage opt-outs through the bot for now.",
      };
    }
    return { error: result.error };
  }

  revalidatePath("/contacts");
  revalidatePath("/");
  return { ok: true, message: optedOut ? "Contact opted out." : "Contact opted back in." };
}
