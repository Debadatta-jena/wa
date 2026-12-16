"use server";

import { revalidatePath } from "next/cache";

import { apiGet, apiSend } from "@/lib/api";
import { requireSession } from "@/lib/auth";
import type { Business } from "@/lib/types";

export interface SettingsState {
  ok?: boolean;
  message?: string;
  error?: string;
  details?: string[];
}

function intOrNull(value: FormDataEntryValue | null): number | null {
  const raw = String(value ?? "").trim();
  if (!raw) return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? Math.round(parsed) : null;
}

export async function updateBusinessAction(
  _prev: SettingsState,
  formData: FormData,
): Promise<SettingsState> {
  await requireSession();
  const id = Number(formData.get("businessId"));
  if (!Number.isInteger(id) || id <= 0) {
    return { error: "Invalid business id." };
  }

  const openHour = intOrNull(formData.get("open_hour"));
  const closeHour = intOrNull(formData.get("close_hour"));
  const slotMinutes = intOrNull(formData.get("slot_minutes"));
  if (openHour === null || closeHour === null || slotMinutes === null) {
    return { error: "Opening hour, closing hour and slot length must be numbers." };
  }

  const dayValues = formData
    .getAll("days")
    .map((value) => Number(value))
    .filter((value) => Number.isInteger(value) && value >= 0 && value <= 6);

  const names = formData.getAll("service_name").map(String);
  const minutes = formData.getAll("service_minutes").map(String);
  const prices = formData.getAll("service_price").map(String);
  const aliases = formData.getAll("service_aliases").map(String);

  let badPrice = false;
  const services = names
    .map((name, index) => {
      const trimmed = name.trim();
      if (!trimmed) return null;
      const aliasList = (aliases[index] ?? "")
        .split(",")
        .map((alias) => alias.trim())
        .filter(Boolean);
      const priceRaw = (prices[index] ?? "").trim();
      const priceCents = priceRaw ? Math.round(Number(priceRaw) * 100) : null;
      if (priceCents !== null && (!Number.isFinite(priceCents) || priceCents < 0)) {
        badPrice = true;
      }
      return {
        name: trimmed,
        minutes: Number(minutes[index] ?? 30),
        ...(priceCents !== null && Number.isFinite(priceCents) && priceCents >= 0
          ? { price_cents: priceCents }
          : {}),
        ...(aliasList.length ? { aliases: aliasList } : {}),
      };
    })
    .filter(
      (service): service is { name: string; minutes: number; price_cents?: number; aliases?: string[] } =>
        service !== null,
    );

  if (badPrice) {
    return { error: "Service prices must be non-negative numbers (for example 25.00)." };
  }

  // This form only edits name/minutes/price/aliases. Scheduling fields that were
  // configured through the API (buffer_minutes, resource_ids) must survive a save.
  const existingByService = new Map<string, Record<string, unknown>>();
  const current = await apiGet<Business>(`/admin/businesses/${id}`);
  if (current.ok && typeof current.data?.services === "string") {
    try {
      const parsed: unknown = JSON.parse(current.data.services);
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (item && typeof item === "object" && typeof (item as { name?: unknown }).name === "string") {
            const record = item as Record<string, unknown>;
            existingByService.set(String(record.name).trim().toLowerCase(), record);
          }
        }
      }
    } catch {
      // Unreadable legacy services: saving the form is still better than failing.
    }
  }
  const mergedServices = services.map((service) => {
    const previous = existingByService.get(service.name.trim().toLowerCase());
    if (!previous) return service;
    return {
      ...service,
      ...(Number.isFinite(Number(previous.buffer_minutes))
        ? { buffer_minutes: Number(previous.buffer_minutes) }
        : {}),
      ...(Array.isArray(previous.resource_ids) && previous.resource_ids.length
        ? { resource_ids: previous.resource_ids }
        : {}),
    };
  });

  const payload = {
    name: String(formData.get("name") ?? "").trim(),
    info: String(formData.get("info") ?? "").trim(),
    currency: String(formData.get("currency") ?? "USD").trim().toUpperCase() || "USD",
    services: mergedServices,
    open_hour: openHour,
    close_hour: closeHour,
    slot_minutes: slotMinutes,
    days: dayValues,
    model: String(formData.get("model") ?? "").trim(),
    reminder_template_name: String(formData.get("reminder_template_name") ?? "").trim(),
    reminder_template_lang: String(formData.get("reminder_template_lang") ?? "").trim() || "en_US",
    timezone: String(formData.get("timezone") ?? "").trim(),
  };

  const result = await apiSend<Record<string, unknown>>("PATCH", `/admin/businesses/${id}`, payload);
  if (!result.ok) {
    if (result.notFound) {
      return { error: "This business no longer exists." };
    }
    return {
      error: result.error,
      details: result.details ?? [],
    };
  }

  revalidatePath("/", "layout");
  revalidatePath("/settings");
  return { ok: true, message: "Settings saved." };
}
