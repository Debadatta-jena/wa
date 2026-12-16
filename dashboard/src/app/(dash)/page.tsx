import type { Metadata } from "next";
import Link from "next/link";

import { BarChart } from "@/components/bar-chart";
import { ChatLinkButtons } from "@/components/chat-link";
import { PageHeader } from "@/components/page-header";
import { ChatIcon } from "@/components/shell/icons";
import { StatCard } from "@/components/stat-card";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { apiGet } from "@/lib/api";
import { groupConversations } from "@/lib/conversations";
import {
  businessTimezone,
  getAnalytics,
  getContacts,
  getPrimaryBusiness,
} from "@/lib/data";
import { formatDateTime, formatMoney, formatMoneyCompact, relativeTime } from "@/lib/format";
import type { Analytics, AnalyticsDay, Message } from "@/lib/types";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Overview",
};

const RANGES = [7, 30, 90] as const;
const DEFAULT_RANGE = 30;

function parseRange(value: string | string[] | undefined): number {
  const raw = Array.isArray(value) ? value[0] : value;
  const parsed = Number(raw);
  return (RANGES as readonly number[]).includes(parsed) ? parsed : DEFAULT_RANGE;
}

interface Bucket {
  label: string;
  hint?: string;
  bookings: number;
  revenue_cents: number;
  messages: number;
  new_contacts: number;
}

/**
 * Group daily rows into at most `max` buckets so 30/90-day charts stay readable.
 * Buckets are summed, never sampled, so totals still match the KPI cards.
 */
function bucketSeries(series: AnalyticsDay[], max = 14): Bucket[] {
  if (series.length <= max) {
    return series.map((day) => ({
      label: day.date.slice(5).replace("-", "/"),
      hint: day.label,
      bookings: day.bookings,
      revenue_cents: day.revenue_cents,
      messages: day.messages_in + day.messages_out,
      new_contacts: day.new_contacts,
    }));
  }
  const size = Math.ceil(series.length / max);
  const buckets: Bucket[] = [];
  for (let i = 0; i < series.length; i += size) {
    const chunk = series.slice(i, i + size);
    const first = chunk[0];
    const last = chunk[chunk.length - 1];
    buckets.push({
      label: first.date.slice(5).replace("-", "/"),
      hint: `${first.label}–${last.label}`,
      bookings: chunk.reduce((sum, day) => sum + day.bookings, 0),
      revenue_cents: chunk.reduce((sum, day) => sum + day.revenue_cents, 0),
      messages: chunk.reduce((sum, day) => sum + day.messages_in + day.messages_out, 0),
      new_contacts: chunk.reduce((sum, day) => sum + day.new_contacts, 0),
    });
  }
  return buckets;
}

function campaignBadge(status: string): { label: string; variant: "success" | "warning" | "outline" | "destructive" | "secondary" } {
  switch (status) {
    case "finished":
      return { label: "Finished", variant: "success" };
    case "cancelled":
      return { label: "Cancelled", variant: "secondary" };
    case "queued":
      return { label: "Sending", variant: "warning" };
    default:
      return { label: status || "Unknown", variant: "outline" };
  }
}

export default async function OverviewPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const days = parseRange(params.days);
  const { business, reachable, error } = await getPrimaryBusiness();

  if (!business) {
    return (
      <>
        <PageHeader title="Overview" description="Today at a glance." />
        <Alert variant={reachable ? "warning" : "error"} title={reachable ? "No business found" : "API unreachable"}>
          {reachable
            ? "The API responded but returned no businesses. Create one through the admin API to get started."
            : `${error ?? "Could not reach the API server."} Empty data is shown until the API is reachable.`}
          <p>
            <Link href="/" className="underline underline-offset-2">
              Retry
            </Link>
          </p>
        </Alert>
      </>
    );
  }

  const businessId = business.id;
  const tz = businessTimezone(business);
  const now = Date.now();

  const [analyticsRes, messagesRes, contactsRes] = await Promise.all([
    getAnalytics(businessId, days),
    apiGet<Message[]>(`/admin/businesses/${businessId}/messages?limit=300`),
    getContacts(businessId),
  ]);

  const analytics: Analytics | null = analyticsRes.analytics;
  const currency = analytics?.currency || business.currency || "USD";
  const contacts = contactsRes.ok ? contactsRes.contacts : [];
  const messages = messagesRes.ok ? messagesRes.data : [];
  const recent = groupConversations(messages, contacts).slice(0, 5);

  if (!analytics) {
    return (
      <>
        <PageHeader title="Overview" description="Business performance at a glance." />
        <Alert variant={analyticsRes.notFound ? "warning" : "error"} title="Business analytics unavailable">
          {analyticsRes.notFound
            ? "This business no longer exists."
            : `${analyticsRes.error ?? "The analytics endpoint did not respond."} Make sure the API server is running the current version.`}
        </Alert>
        <div className="mt-5 flex gap-2">
          <Link href="/" className={buttonVariants({ variant: "outline", size: "sm" })}>
            Retry
          </Link>
        </div>
      </>
    );
  }

  const { kpis } = analytics;
  const money = (cents: number | null | undefined) => formatMoney(cents, currency);
  const moneyCompact = (cents: number | null | undefined) => formatMoneyCompact(cents, currency);
  const buckets = bucketSeries(analytics.series);

  const revenueChart = buckets.map((bucket) => ({
    label: bucket.label,
    value: Math.round(bucket.revenue_cents / 100),
    hint: bucket.hint,
  }));
  const bookingsChart = buckets.map((bucket) => ({
    label: bucket.label,
    value: bucket.bookings,
    hint: bucket.hint,
  }));
  const messagesChart = buckets.map((bucket) => ({
    label: bucket.label,
    value: bucket.messages,
    hint: bucket.hint,
  }));

  const campaignAttempts = kpis.campaign_sent + kpis.campaign_failed + kpis.campaign_skipped;
  const deliveryRate =
    campaignAttempts > 0 ? Math.round((kpis.campaign_sent / campaignAttempts) * 100) : null;

  return (
    <>
      <PageHeader
        title="Overview"
        description={`Business performance for the last ${days} days${tz ? ` · ${tz}` : ""}.`}
        actions={
          <div className="flex flex-wrap items-center gap-1.5">
            <div className="inline-flex overflow-hidden rounded-md border" role="group" aria-label="Date range">
              {RANGES.map((value) => (
                <Link
                  key={value}
                  href={`/?days=${value}`}
                  aria-current={value === days ? "page" : undefined}
                  className={
                    value === days
                      ? "bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground"
                      : "px-3 py-1.5 text-xs font-medium text-muted-foreground hover:bg-muted"
                  }
                >
                  {value}d
                </Link>
              ))}
            </div>
            <Link href="/" className={buttonVariants({ variant: "outline", size: "sm" })}>
              Refresh
            </Link>
          </div>
        }
      />

      <Card className="mb-5 overflow-hidden border-emerald-500/25 bg-gradient-to-br from-emerald-500/10 via-transparent to-transparent">
        <CardContent className="flex flex-col gap-4 p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5">
          <div className="flex items-start gap-3">
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-[#008069] text-white shadow-sm">
              <ChatIcon className="h-5 w-5" />
            </span>
            <div className="min-w-0">
              <p className="text-sm font-semibold">Customer chat window</p>
              <p className="mt-0.5 max-w-xl text-sm text-muted-foreground">
                The booking assistant your customers talk to, in a familiar WhatsApp-style window.
                Open it to run through the flow, or copy the link and share it.
              </p>
            </div>
          </div>
          <ChatLinkButtons />
        </CardContent>
      </Card>

      <p className="mb-4 text-xs text-muted-foreground">
        {analytics.range.from_date} → {analytics.range.to_date} · revenue counts confirmed appointments
        starting in this window, priced from the booking snapshot.
      </p>

      <section aria-label="Revenue and bookings" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard
          label={`Revenue · ${days}d`}
          value={money(kpis.revenue_cents)}
          hint={`${money(kpis.revenue_today_cents)} today`}
          tone="success"
        />
        <StatCard
          label={`Bookings · ${days}d`}
          value={kpis.bookings}
          hint={`${kpis.bookings_today} today · ${kpis.bookings_cancelled} cancelled`}
        />
        <StatCard
          label="Average ticket"
          value={money(kpis.avg_ticket_cents)}
          hint="Confirmed bookings per appointment"
        />
        <StatCard
          label="Upcoming"
          value={kpis.upcoming}
          hint="Confirmed appointments still to come"
        />
      </section>

      <section aria-label="Customers and messaging" className="mt-3 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard
          label="New customers"
          value={kpis.new_contacts}
          hint={`${kpis.new_contacts_today} today · ${kpis.total_contacts} total`}
        />
        <StatCard
          label="Active customers"
          value={kpis.active_customers}
          hint="Unique people who messaged in this window"
        />
        <StatCard
          label="Messages"
          value={kpis.messages_in + kpis.messages_out}
          hint={`${kpis.messages_in} in · ${kpis.messages_out} out`}
        />
        <StatCard
          label="Campaign sends"
          value={kpis.campaign_sent}
          hint={
            deliveryRate === null
              ? "No campaigns in this window"
              : `${deliveryRate}% delivered · ${kpis.campaign_failed} failed`
          }
          tone={kpis.campaign_failed > 0 ? "warning" : "default"}
        />
      </section>

      <section aria-label="Operational health" className="mt-3 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard
          label="Outbox failures"
          value={kpis.outbox_dead}
          hint="Dead jobs needing attention"
          tone={kpis.outbox_dead > 0 ? "warning" : "default"}
        />
        <StatCard label="Opted out" value={kpis.opted_out} hint="Contacts who asked to stop" />
        <StatCard label="Campaigns" value={kpis.campaigns} hint="Created in this window" />
        <StatCard
          label="Messages today"
          value={kpis.messages_today}
          hint="Inbound + outbound"
        />
      </section>

      <div className="mt-5 grid gap-5 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Revenue · last {days} days</CardTitle>
            <CardDescription>
              Confirmed appointment value per {buckets.length < analytics.series.length ? "bucket" : "day"}.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <BarChart
              data={revenueChart}
              height={160}
              emptyLabel={`No confirmed bookings in the last ${days} days.`}
            />
            {kpis.revenue_cents > 0 ? (
              <p className="mt-3 text-xs text-muted-foreground">
                Total {money(kpis.revenue_cents)} · average {moneyCompact(kpis.avg_ticket_cents)} per booking.
              </p>
            ) : null}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Bookings &amp; conversations</CardTitle>
            <CardDescription>Confirmed bookings and messages exchanged.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-5">
            <div>
              <p className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                Confirmed bookings
              </p>
              <BarChart data={bookingsChart} height={110} emptyLabel="No bookings yet." />
            </div>
            <div>
              <p className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                Messages
              </p>
              <BarChart data={messagesChart} height={110} emptyLabel="No messages yet." />
            </div>
          </CardContent>
        </Card>
      </div>

      <div className="mt-5 grid gap-5 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Top services</CardTitle>
            <CardDescription>Booked revenue by service in this window.</CardDescription>
          </CardHeader>
          <CardContent className="px-0 sm:px-2">
            {analytics.services.length === 0 ? (
              <div className="px-4">
                <EmptyState
                  title="No booked services yet"
                  description="Service revenue appears once the bot confirms appointments."
                />
              </div>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Service</TableHead>
                    <TableHead className="text-right">Booked</TableHead>
                    <TableHead className="text-right">Revenue</TableHead>
                    <TableHead className="text-right">Share</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {analytics.services.slice(0, 8).map((row) => (
                    <TableRow key={row.service}>
                      <TableCell className="max-w-[16rem] truncate font-medium">{row.service}</TableCell>
                      <TableCell className="text-right tabular-nums">
                        {row.bookings}
                        {row.cancelled > 0 ? (
                          <span className="ml-1 text-xs text-muted-foreground">({row.cancelled} canc.)</span>
                        ) : null}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{money(row.revenue_cents)}</TableCell>
                      <TableCell className="text-right tabular-nums text-muted-foreground">
                        {row.share.toFixed(1)}%
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex-row items-center justify-between">
            <div>
              <CardTitle>Recent campaigns</CardTitle>
              <CardDescription>Latest broadcasts and their delivery.</CardDescription>
            </div>
            <Link
              href="/broadcasts"
              className="text-xs font-medium text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
            >
              View all
            </Link>
          </CardHeader>
          <CardContent>
            {analytics.campaigns.length === 0 ? (
              <EmptyState
                title="No campaigns yet"
                description="Create a broadcast to reach customers with an approved template."
              />
            ) : (
              <ul className="divide-y">
                {analytics.campaigns.map((campaign) => {
                  const badge = campaignBadge(campaign.status);
                  const settled = campaign.sent + campaign.failed + campaign.skipped;
                  return (
                    <li key={campaign.id}>
                      <Link
                        href={`/broadcasts?highlight=${campaign.id}`}
                        className="flex items-center justify-between gap-3 py-3 transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <span className="min-w-0">
                          <span className="block truncate text-sm font-medium">
                            {campaign.name || campaign.template_name}
                          </span>
                          <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                            {settled}/{campaign.total} processed · {campaign.sent} sent
                            {campaign.failed > 0 ? ` · ${campaign.failed} failed` : ""}
                          </span>
                        </span>
                        <span className="flex shrink-0 flex-col items-end gap-1">
                          <Badge variant={badge.variant}>{badge.label}</Badge>
                          <span className="text-[11px] text-muted-foreground">
                            {relativeTime(campaign.created_at, now)}
                          </span>
                        </span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>

      <div className="mt-5 grid gap-5 lg:grid-cols-2">
        <Card>
          <CardHeader className="flex-row items-center justify-between">
            <div>
              <CardTitle>Recent conversations</CardTitle>
              <CardDescription>The five most recently active customers.</CardDescription>
            </div>
            <Link
              href="/conversations"
              className="text-xs font-medium text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
            >
              View all
            </Link>
          </CardHeader>
          <CardContent>
            {!messagesRes.ok ? (
              <EmptyState title="Messages unavailable" description={messagesRes.error} />
            ) : recent.length === 0 ? (
              <EmptyState
                title="No conversations yet"
                description="Messages will appear here once customers start chatting with the bot."
              />
            ) : (
              <ul className="divide-y">
                {recent.map((conversation) => (
                  <li key={conversation.customer}>
                    <Link
                      href={`/conversations?customer=${encodeURIComponent(conversation.customer)}`}
                      className="flex items-start gap-3 py-3 transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-emerald-100 text-xs font-semibold text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300">
                        {(conversation.name || conversation.customer).slice(0, 1).toUpperCase()}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-2">
                          <span className="truncate text-sm font-medium">
                            {conversation.name || conversation.customer}
                          </span>
                          {conversation.name ? (
                            <span className="truncate text-[11px] text-muted-foreground">
                              {conversation.customer}
                            </span>
                          ) : null}
                        </span>
                        <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                          {conversation.lastMessage.role === "assistant"
                            ? conversation.lastMessage.author === "human"
                              ? "You: "
                              : "Bot: "
                            : ""}
                          {conversation.lastMessage.body}
                        </span>
                      </span>
                      <span className="shrink-0 text-right">
                        <span className="block text-[11px] text-muted-foreground">
                          {relativeTime(conversation.lastMessage.ts, now)}
                        </span>
                        {conversation.lastMessage.role === "user" ? (
                          <Badge variant="outline" className="mt-1">
                            inbound
                          </Badge>
                        ) : null}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Delivery health</CardTitle>
            <CardDescription>Outbox state for all queued messages.</CardDescription>
          </CardHeader>
          <CardContent>
            <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              {[
                { key: "pending", label: "Pending", tone: "text-muted-foreground" },
                { key: "sending", label: "Sending", tone: "text-muted-foreground" },
                { key: "sent", label: "Sent", tone: "text-emerald-600 dark:text-emerald-400" },
                { key: "dead", label: "Dead", tone: "text-red-600 dark:text-red-400" },
              ].map((item) => (
                <div key={item.key} className="rounded-md border p-3">
                  <dt className="text-xs uppercase tracking-wide text-muted-foreground">{item.label}</dt>
                  <dd className={`mt-1 text-xl font-semibold tabular-nums ${item.tone}`}>
                    {analytics.outbox[item.key] ?? 0}
                  </dd>
                </div>
              ))}
            </dl>
            <p className="mt-3 text-xs text-muted-foreground">
              Data refreshed at {formatDateTime(now, tz)}. Reload for the latest state.
            </p>
          </CardContent>
        </Card>
      </div>
    </>
  );
}
