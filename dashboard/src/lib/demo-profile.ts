import type { ChatProfile } from "@/lib/chat-engine";

/**
 * Sample business used by the public chat demo at /demo. It mirrors the seeded
 * "Glow Studio" tenant so the showcase looks exactly like a real customer chat,
 * but it never touches the database or the API.
 */
export const DEMO_PROFILE: ChatProfile = {
  name: "Glow Studio",
  currency: "USD",
  services: [
    { name: "Haircut", minutes: 30, price_cents: 2000, aliases: ["hair cut", "trim", "fade"] },
    { name: "Facial", minutes: 60, price_cents: 3500, aliases: ["face"] },
    { name: "Massage", minutes: 60, price_cents: 5000, aliases: ["deep tissue"] },
  ],
  open_hour: 9,
  close_hour: 18,
  slot_minutes: 30,
  days: [1, 2, 3, 4, 5, 6],
  timezone: "Asia/Kolkata",
  info: "Glow Studio - salon and wellness studio, 12 Main Street. Walk-ins welcome. Free parking behind the building.",
};
