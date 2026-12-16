import type { Metadata, Viewport } from "next";
import { notFound } from "next/navigation";

import { ChatWindow } from "../chat-window";
import { ChatUnavailable } from "../chat-unavailable";
import { getPublicBusiness } from "@/lib/data";
import { toChatProfile } from "@/lib/chat-profile";

/**
 * Public per-business chat. The business profile changes rarely, so the page is
 * cached for a minute and can be served by a CDN; live availability and the
 * booking itself still go straight to the API.
 */
export const revalidate = 60;

export const viewport: Viewport = {
  themeColor: "#008069",
  width: "device-width",
  initialScale: 1,
};

interface PageProps {
  params: Promise<{ slug: string }>;
}

/**
 * Unknown slugs are rendered on first request and then cached (ISR), so a
 * marketing burst hits the cache instead of the origin. Returning no params at
 * build time keeps the build independent of a running API.
 */
export function generateStaticParams(): Array<{ slug: string }> {
  return [];
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { slug } = await params;
  const { profile } = await getPublicBusiness(slug);
  return {
    title: profile?.name ? `Chat · ${profile.name}` : "Chat",
    description: "Book an appointment in a chat window.",
    robots: { index: false, follow: false },
  };
}

export default async function ChatBySlugPage({ params }: PageProps) {
  const { slug } = await params;
  const { profile, status } = await getPublicBusiness(slug);
  if (status === 404) notFound();
  if (!profile) return <ChatUnavailable />;
  return <ChatWindow profile={toChatProfile(profile)} slug={slug} />;
}
