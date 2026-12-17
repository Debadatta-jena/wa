import type { Metadata } from "next";

import { CalendarFeed } from "@/components/calendar-feed";
import { ChatLink } from "@/components/chat-link";
import { DeleteBusinessButton } from "@/components/delete-business-button";
import { PageHeader } from "@/components/page-header";
import { SessionsCard } from "@/components/sessions-card";
import { SettingsForm } from "@/components/settings-form";
import { TwoFactorCard } from "@/components/two-factor-card";
import { Alert } from "@/components/ui/alert";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { apiGet } from "@/lib/api";
import { businessTimezone, getCalendarLink, getPrimaryBusiness, parseServices } from "@/lib/data";
import type { Business, TwoFactorStatus, UserSessionInfo } from "@/lib/types";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Settings",
};

export default async function SettingsPage() {
  const { business, reachable, error } = await getPrimaryBusiness();

  if (!business) {
    return (
      <>
        <PageHeader title="Settings" description="Business profile and bot configuration." />
        <Alert variant={reachable ? "warning" : "error"} title={reachable ? "No business found" : "API unreachable"}>
          {reachable
            ? "Create a business through the admin API before editing settings."
            : `${error ?? "Could not reach the API server."} Settings are unavailable while the API is offline.`}
        </Alert>
      </>
    );
  }

  const tz = businessTimezone(business);
  const services = parseServices(business);
  const [calendar, sessionsResult, twoFactorResult] = await Promise.all([
    getCalendarLink(business.id),
    apiGet<UserSessionInfo[]>("/auth/sessions"),
    apiGet<TwoFactorStatus>("/auth/2fa/status"),
  ]);
  const sessions = sessionsResult.ok && Array.isArray(sessionsResult.data) ? sessionsResult.data : [];
  const twoFactor: TwoFactorStatus =
    twoFactorResult.ok && twoFactorResult.data
      ? twoFactorResult.data
      : { enabled: false, recovery_codes_remaining: 0 };
  // Credentials never need to reach the browser; keep the RSC payload minimal.
  const formBusiness: Business = { ...business, phone_number_id: "", wa_token: null };

  // The feed must be reachable by a browser/calendar app, not just this container.
  // Prefer PUBLIC_API_URL; otherwise use API_URL when it is loopback (local dev),
  // and finally fall back to the dashboard origin (Caddy routes /calendar there).
  const configured = process.env.PUBLIC_API_URL?.trim();
  const apiUrl = (process.env.API_URL ?? "").trim().replace(/\/+$/, "");
  const loopback = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(apiUrl);
  const feedBase = configured || (loopback ? apiUrl : undefined);

  return (
    <>
      <PageHeader
        title="Settings"
        description="Changes are saved through the API and apply to the bot immediately."
      />

      <Card className="mb-5">
        <CardContent className="grid gap-4 p-5 text-sm sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <p className="text-xs uppercase tracking-wide text-muted-foreground">Business ID</p>
            <p className="mt-0.5 font-medium tabular-nums">{business.id}</p>
          </div>
          <div>
            <p className="text-xs uppercase tracking-wide text-muted-foreground">Currency</p>
            <p className="mt-0.5 font-medium">{business.currency || "USD"}</p>
          </div>
          <div>
            <p className="text-xs uppercase tracking-wide text-muted-foreground">WABA ID</p>
            <p className="mt-0.5 font-medium">{business.wa_waba_id || "—"}</p>
          </div>
          <div>
            <p className="text-xs uppercase tracking-wide text-muted-foreground">Timezone</p>
            <p className="mt-0.5 font-medium">{tz || "Server default"}</p>
          </div>
        </CardContent>
      </Card>

      <Alert variant="info" className="mb-5">
        Reminder templates must already exist and be approved in WhatsApp Manager. Changing the
        template here only changes which template the bot requests.
      </Alert>

      <SettingsForm business={formBusiness} services={services} />

      <Card className="mt-6">
        <CardHeader>
          <CardTitle>Calendar feed</CardTitle>
          <CardDescription>
            Read-only subscription of upcoming confirmed appointments for Google Calendar, Outlook
            or Apple Calendar. Cancelled and past bookings are excluded.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {calendar.ok ? (
            <CalendarFeed path={calendar.path} baseUrl={feedBase} />
          ) : (
            <Alert variant="warning" title="Calendar feed unavailable">
              {calendar.error}
            </Alert>
          )}
        </CardContent>
      </Card>

      <Card className="mt-6">
        <CardHeader>
          <CardTitle>Customer chat window</CardTitle>
          <CardDescription>
            A standalone booking window in the style of WhatsApp. It answers with this
            business&apos;s services, prices, opening hours and availability, and needs no sign-in.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <ChatLink path={business.slug ? `/chat/${business.slug}` : "/chat"} />
          <p className="mt-3 text-xs text-muted-foreground">
            Showing this to a client?{" "}
            <a href="/demo" target="_blank" rel="noreferrer" className="underline underline-offset-2">
              Open the interactive demo chat
            </a>{" "}
            - same window, sample business, nothing is booked.
          </p>
        </CardContent>
      </Card>

      {business.role === "owner" ? (
        <Card className="mt-6">
          <CardHeader>
            <CardTitle>WhatsApp channel</CardTitle>
            <CardDescription>
              Connect this business&apos;s own Meta WhatsApp Cloud API credentials, webhook and app
              subscription.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <a
              href="/channels"
              className="inline-flex h-8 items-center rounded-md border px-3 text-sm font-medium hover:bg-accent"
            >
              Open WhatsApp channel settings
            </a>
          </CardContent>
        </Card>
      ) : null}

      <TwoFactorCard status={twoFactor} />

      <SessionsCard sessions={sessions} />

      {business.role === "owner" ? (
        <Card className="mt-6">
          <CardHeader>
            <CardTitle>Data &amp; account</CardTitle>
            <CardDescription>
              Export everything stored for this business, or close it permanently.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-wrap items-start gap-3">
            <a href="/settings/export" className="inline-flex h-8 items-center rounded-md border px-3 text-sm font-medium hover:bg-accent">
              Export all data (JSON)
            </a>
            <DeleteBusinessButton businessId={business.id} businessName={business.name} />
          </CardContent>
        </Card>
      ) : null}
    </>
  );
}
