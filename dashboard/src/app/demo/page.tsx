import type { Metadata, Viewport } from "next";
import Link from "next/link";

import { ChatWindow } from "../chat/chat-window";
import { apiRequest } from "@/lib/api";
import { DEMO_PROFILE } from "@/lib/demo-profile";

/**
 * Public, interactive demo of the customer chat window. Everything runs in the
 * browser with the same engine as the real chat; confirmations are never sent to
 * the API, so nothing is booked and no data is written.
 */
export const metadata: Metadata = {
  title: "Chat demo",
  description: "Try the customer booking chat the way your clients see it - no sign-up needed.",
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  themeColor: "#008069",
  width: "device-width",
  initialScale: 1,
};

export default async function DemoChatPage() {
  // Free-text questions the scripted engine cannot answer are sent to the
  // assistant of the tenant this showcase mirrors (same flows/KB/LLM as
  // WhatsApp). Without a reachable API the demo simply stays scripted.
  const tenants = await apiRequest<Array<{ slug?: string }>>(
    "/admin/businesses?slug=glow-studio&limit=1",
    { auth: "key" },
  );
  const slug = tenants.ok ? tenants.data?.[0]?.slug ?? undefined : undefined;

  return (
    <div className="relative">
      <ChatWindow profile={DEMO_PROFILE} slug={slug} demo />

      <p className="pointer-events-none absolute inset-x-0 bottom-3 z-10 hidden justify-center text-center text-xs text-slate-600 sm:flex">
        Interactive demo - no real booking is made; free-text answers come from the local AI model.{" "}
        <Link href="/login" className="pointer-events-auto ml-1 underline underline-offset-2">
          Sign in
        </Link>
      </p>
    </div>
  );
}
