"use server";

import { revalidatePath } from "next/cache";

import type { ActionState } from "@/actions/bookings";
import { apiSend } from "@/lib/api";
import { requireSession } from "@/lib/auth";

/** Shared helpers for the schedule page (resources, hours, holidays). */

function businessIdFrom(formData: FormData): number | null {
  const id = Number(formData.get("businessId"));
  return Number.isInteger(id) && id > 0 ? id : null;
}

function positiveId(value: FormDataEntryValue | null): number | null {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
}

/** "HH:MM" -> minutes from midnight; "24:00" is accepted for a closing time. */
function minutesFromTime(value: FormDataEntryValue | string | null): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(value ?? "").trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (!Number.isInteger(hours) || !Number.isInteger(minutes)) return null;
  if (hours < 0 || hours > 24 || minutes < 0 || minutes > 59) return null;
  const total = hours * 60 + minutes;
  return total >= 0 && total <= 1440 ? total : null;
}

function unavailable(result: { notFound: boolean; error: string }): ActionState {
  if (result.notFound) {
    return { error: "This scheduling endpoint is not available on the API version you are running." };
  }
  return { error: result.error };
}

/** True only for a real YYYY-MM-DD date (rejects 2026-02-30). */
function isRealDateIso(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

export async function createResourceAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  await requireSession();
  const businessId = businessIdFrom(formData);
  const name = String(formData.get("name") ?? "").trim();
  if (!businessId) return { error: "Invalid business id." };
  if (!name) return { error: "Give the resource a name." };
  if (name.length > 80) return { error: "Name must be 80 characters or fewer." };

  const result = await apiSend<{ id?: number }>("POST", `/admin/businesses/${businessId}/resources`, {
    name,
  });
  if (!result.ok) return unavailable(result);

  revalidatePath("/schedule");
  revalidatePath("/");
  return { ok: true, message: `${name} added.` };
}

export async function setResourceActiveAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  await requireSession();
  const businessId = businessIdFrom(formData);
  const id = positiveId(formData.get("id"));
  const active = formData.get("active") === "true";
  if (!businessId || !id) return { error: "Invalid resource." };

  const result = await apiSend<{ active?: unknown }>(
    "PATCH",
    `/admin/businesses/${businessId}/resources/${id}`,
    { active },
  );
  if (!result.ok) return unavailable(result);

  revalidatePath("/schedule");
  return { ok: true, message: active ? "Resource is bookable again." : "Resource paused." };
}

export async function saveBusinessHoursAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  await requireSession();
  const businessId = businessIdFrom(formData);
  if (!businessId) return { error: "Invalid business id." };

  const rawResource = String(formData.get("resourceId") ?? "").trim();
  let resourceId: number | null = null;
  if (rawResource) {
    const parsed = Number(rawResource);
    if (!Number.isInteger(parsed) || parsed <= 0) return { error: "Invalid resource." };
    resourceId = parsed;
  }

  const weekdays = formData.getAll("weekday");
  const opens = formData.getAll("opens");
  const closes = formData.getAll("closes");
  const hours: Array<{ weekday: number; opens: number; closes: number }> = [];

  for (let i = 0; i < weekdays.length; i += 1) {
    const weekday = Number(weekdays[i]);
    const open = minutesFromTime(opens[i]);
    const close = minutesFromTime(closes[i]);
    if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6) {
      return { error: "Invalid weekday in the hours form." };
    }
    if (open === null || close === null) {
      return { error: "Every open day needs a valid opening and closing time." };
    }
    if (close <= open) {
      return { error: "Closing time must be after opening time." };
    }
    hours.push({ weekday, opens: open, closes: close });
  }

  if (!hours.length) {
    return { error: "Mark at least one day as open, or use “Inherit business hours”." };
  }

  const body: Record<string, unknown> = { hours };
  if (resourceId !== null) body.resource_id = resourceId;

  const result = await apiSend<unknown[]>("PUT", `/admin/businesses/${businessId}/hours`, body);
  if (!result.ok) return unavailable(result);

  revalidatePath("/schedule");
  revalidatePath("/bookings");
  revalidatePath("/");
  return {
    ok: true,
    message: resourceId === null ? "Opening hours saved." : "Resource hours saved.",
  };
}

/** Remove a resource's custom windows so it falls back to business hours. */
export async function inheritBusinessHoursAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  await requireSession();
  const businessId = businessIdFrom(formData);
  const resourceId = positiveId(formData.get("resourceId"));
  if (!businessId || !resourceId) return { error: "Invalid resource." };

  const result = await apiSend<unknown[]>("PUT", `/admin/businesses/${businessId}/hours`, {
    resource_id: resourceId,
    hours: [],
  });
  if (!result.ok) return unavailable(result);

  revalidatePath("/schedule");
  revalidatePath("/bookings");
  return { ok: true, message: "This resource now follows the business hours." };
}

export async function addHolidayAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  await requireSession();
  const businessId = businessIdFrom(formData);
  const date = String(formData.get("date") ?? "").trim();
  const reason = String(formData.get("reason") ?? "").trim();
  const resource = String(formData.get("resource_id") ?? "").trim();
  if (!businessId) return { error: "Invalid business id." };
  if (!isRealDateIso(date)) return { error: "Pick a valid date." };

  const resourceId = resource ? Number(resource) : null;
  if (resource && (!Number.isInteger(resourceId) || Number(resourceId) <= 0)) {
    return { error: "Invalid resource." };
  }

  const result = await apiSend<{ id?: number }>("POST", `/admin/businesses/${businessId}/holidays`, {
    date,
    reason: reason || null,
    resource_id: resourceId,
  });
  if (!result.ok) return unavailable(result);

  revalidatePath("/schedule");
  revalidatePath("/bookings");
  return { ok: true, message: `Holiday added for ${date}.` };
}

export async function deleteHolidayAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  await requireSession();
  const businessId = businessIdFrom(formData);
  const id = positiveId(formData.get("id"));
  if (!businessId || !id) return { error: "Invalid holiday." };

  const result = await apiSend<unknown>(
    "DELETE",
    `/admin/businesses/${businessId}/holidays/${id}`,
  );
  if (!result.ok) return unavailable(result);

  revalidatePath("/schedule");
  revalidatePath("/bookings");
  return { ok: true, message: "Holiday removed." };
}
