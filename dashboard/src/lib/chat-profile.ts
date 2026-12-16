import type { ChatProfile, ChatService } from "@/lib/chat-engine";

/** Shape of `GET /public/businesses/:slug` (never includes credentials). */
export interface PublicBusiness {
  name: string;
  slug: string;
  info?: string | null;
  currency?: string | null;
  timezone?: string | null;
  open_hour?: number | null;
  close_hour?: number | null;
  slot_minutes?: number | null;
  days?: string | null;
  services?: ChatService[];
}

export function parseDays(raw: string | undefined | null): number[] {
  const days = String(raw ?? "")
    .split(",")
    .map((value) => Number(value.trim()))
    .filter((value) => Number.isInteger(value) && value >= 0 && value <= 6);
  return days.length ? [...new Set(days)] : [0, 1, 2, 3, 4, 5, 6];
}

/** Convert the public API payload into the engine's profile. */
export function toChatProfile(business: PublicBusiness): ChatProfile {
  const services = Array.isArray(business.services) ? business.services : [];
  return {
    name: business.name,
    currency: (business.currency || "USD").toUpperCase(),
    services: services
      .filter((service) => service && typeof service.name === "string" && service.name)
      .map((service) => ({
        name: service.name,
        ...(Number.isFinite(Number(service.minutes)) ? { minutes: Number(service.minutes) } : {}),
        ...(Number.isFinite(Number(service.price_cents))
          ? { price_cents: Number(service.price_cents) }
          : {}),
        ...(Array.isArray(service.aliases) ? { aliases: service.aliases } : {}),
      })),
    open_hour: Number.isFinite(Number(business.open_hour)) ? Number(business.open_hour) : 9,
    close_hour: Number.isFinite(Number(business.close_hour)) ? Number(business.close_hour) : 18,
    slot_minutes: Number.isFinite(Number(business.slot_minutes)) ? Number(business.slot_minutes) : 30,
    days: parseDays(business.days),
    timezone: business.timezone ?? undefined,
    info: business.info ?? undefined,
  };
}
