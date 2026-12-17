import type { Metadata } from "next";

import { AppShell } from "@/components/shell/app-shell";
import { isPlatformAdmin, requireSession } from "@/lib/auth";
import { businessTimezone, getPrimaryBusiness } from "@/lib/data";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Overview",
};

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  const session = await requireSession();
  const { business, reachable, status } = await getPrimaryBusiness();

  const offline = !reachable;
  const businessName = business?.name ?? (offline ? "Booking dashboard" : "No business configured");
  const tz = businessTimezone(business);

  const subtitleParts: string[] = [];
  if (business) subtitleParts.push("WhatsApp Business");
  if (tz) subtitleParts.push(tz);
  if (offline) subtitleParts.push(status ? `API error ${status}` : "API unreachable");
  if (!business && reachable) subtitleParts.push("Create a business to get started");

  return (
    <AppShell
      businessName={businessName}
      businessSubtitle={subtitleParts.join(" · ") || "Staff dashboard"}
      offline={offline}
      businesses={session.businesses}
      currentBusinessId={business?.id ?? null}
      role={typeof business?.role === "string" ? business.role : null}
      platformAdmin={isPlatformAdmin(session)}
      userEmail={session.user.email}
      chatPath={business?.slug ? `/chat/${business.slug}` : "/chat"}
    >
      {children}
    </AppShell>
  );
}
