import type { Metadata, Viewport } from "next";
import { cache } from "react";

import { ChatWindow } from "./chat-window";
import type { ChatProfile, ChatService } from "@/lib/chat-engine";
import { apiGetCached } from "@/lib/api";
import { businessTimezone, parseServices } from "@/lib/data";
import type { Business } from "@/lib/types";

/**
 * The chat page is public and changes rarely (business name, services, hours).
 * Rendering it per view makes a marketing burst an origin problem, so the page
 * is cached for a minute and can be served by a CDN. Live availability and
 * booking still go straight to the API from the browser.
 */
export const revalidate = 60;

const getChatBusiness = cache(async (): Promise<Business | null> => {
  const result = await apiGetCached<Business[]>("/admin/businesses?limit=1", 60);
  return result.ok && Array.isArray(result.data) ? (result.data[0] ?? null) : null;
});

export async function generateMetadata(): Promise<Metadata> {
  const business = await getChatBusiness();
  return {
    title: business?.name ? `Chat · ${business.name}` : "Chat",
    description: "Book an appointment in a chat window.",
    robots: { index: false, follow: false },
  };
}

export const viewport: Viewport = {
  themeColor: "#008069",
  width: "device-width",
  initialScale: 1,
};

/** Used only when the API cannot be reached, so the chat still opens. */
const FALLBACK: ChatProfile = {
  name: "Glow Studio",
  currency: "USD",
  services: [
    { name: "Haircut", minutes: 30, price_cents: 2000, aliases: ["hair cut", "trim", "fade"] },
    { name: "Facial", minutes: 60, price_cents: 3500, aliases: ["face"] },
    { name: "Massage", minutes: 60, price_cents: 5000 },
  ],
  open_hour: 9,
  close_hour: 18,
  slot_minutes: 30,
  days: [1, 2, 3, 4, 5, 6],
  timezone: "Asia/Kolkata",
  info: "Salon and wellness studio at 12 Main Street. Walk-ins welcome.",
};

function parseDays(raw: string | undefined): number[] {
  const days = String(raw ?? "")
    .split(",")
    .map((value) => Number(value.trim()))
    .filter((value) => Number.isInteger(value) && value >= 0 && value <= 6);
  return days.length ? [...new Set(days)] : [0, 1, 2, 3, 4, 5, 6];
}

function profileFrom(business: Business, services: ChatService[]): ChatProfile {
  return {
    name: business.name,
    currency: (business.currency || "USD").toUpperCase(),
    services,
    open_hour: Number.isFinite(Number(business.open_hour)) ? Number(business.open_hour) : 9,
    close_hour: Number.isFinite(Number(business.close_hour)) ? Number(business.close_hour) : 18,
    slot_minutes: Number.isFinite(Number(business.slot_minutes)) ? Number(business.slot_minutes) : 30,
    days: parseDays(business.days),
    timezone: businessTimezone(business),
    info: business.info,
  };
}

export default async function ChatPage() {
  const business = await getChatBusiness();
  const services = business ? parseServices(business) : [];

  const profile =
    business && services.length
      ? profileFrom(
          business,
          services.map((service) => ({
            name: service.name,
            minutes: service.minutes,
            ...(service.price_cents !== undefined ? { price_cents: service.price_cents } : {}),
            ...(service.aliases ? { aliases: service.aliases } : {}),
          })),
        )
      : FALLBACK;

  return <ChatWindow profile={profile} />;
}
