import type { Metadata, Viewport } from "next";

import { ChatWindow } from "./chat-window";
import { ChatUnavailable } from "./chat-unavailable";
import { getFirstBusinessSlug, getPublicBusiness } from "@/lib/data";
import { toChatProfile } from "@/lib/chat-profile";

/**
 * Legacy /chat URL: resolves the first business with the shared admin key and
 * renders its chat. Multi-tenant customers use /chat/<slug>, which is fully
 * public and cached per business.
 */
export const revalidate = 60;

export async function generateMetadata(): Promise<Metadata> {
  const slug = await getFirstBusinessSlug();
  const { profile } = slug ? await getPublicBusiness(slug) : { profile: null };
  return {
    title: profile?.name ? `Chat · ${profile.name}` : "Chat",
    description: "Book an appointment in a chat window.",
    robots: { index: false, follow: false },
  };
}

export const viewport: Viewport = {
  themeColor: "#008069",
  width: "device-width",
  initialScale: 1,
};

export default async function ChatPage() {
  const slug = await getFirstBusinessSlug();
  const { profile } = slug ? await getPublicBusiness(slug) : { profile: null };
  if (!slug || !profile) return <ChatUnavailable />;
  return <ChatWindow profile={toChatProfile(profile)} slug={slug} />;
}
