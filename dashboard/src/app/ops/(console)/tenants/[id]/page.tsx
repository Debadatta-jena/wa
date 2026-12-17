import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { PageHeader } from "@/components/page-header";
import { StatCard } from "@/components/stat-card";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatDateTime, formatMoney, formatUsdMicros } from "@/lib/format";
import { getPlatformTenant } from "@/lib/platform";
import { TenantPlanCard } from "@/components/ops/tenant-plan-card";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Tenant",
};

const WINDOWS = [7, 30, 90] as const;
const OUTBOX_STATUSES = ["pending", "sending", "sent", "failed", "dead"] as const;

function windowDays(value: string | string[] | undefined): number {
  const requested = Number(Array.isArray(value) ? value[0] : value);
  return WINDOWS.includes(requested as (typeof WINDOWS)[number]) ? requested : 30;
}

interface PageProps {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export default async function OpsTenantPage({ params, searchParams }: PageProps) {
  const { id: rawId } = await params;
  const id = Number(rawId);
  if (!Number.isInteger(id) || id <= 0) notFound();

  const query = await searchParams;
  const days = windowDays(query.days);
  const result = await getPlatformTenant(id, { days });
  if (!result.ok && result.notFound) notFound();

  if (!result.ok) {
    return (
      <>
        <PageHeader title={`Tenant #${id}`} description="Client business detail." />
        <Alert variant="error" title="Could not load this tenant">
          {result.error}
        </Alert>
      </>
    );
  }

  const { business, team, assets, activity, usage, billing, window } = result.data;
  const currency = business.currency ?? "USD";
  const planVariant =
    business.plan === "pro" ? "success" : business.plan === "trial" ? "warning" : "outline";

  return (
    <>
      <PageHeader
        title={business.name}
        description={`#${business.id}${business.slug ? ` · ${business.slug}` : ""} · joined ${formatDateTime(business.created_at)}`}
        actions={
          <>
            <Link href="/ops/tenants" className={buttonVariants({ variant: "outline", size: "sm" })}>
              All tenants
            </Link>
            {business.slug ? (
              <a
                href={`/chat/${business.slug}`}
                target="_blank"
                rel="noreferrer"
                className={buttonVariants({ variant: "outline", size: "sm" })}
              >
                Open public chat
              </a>
            ) : null}
          </>
        }
      />

      <div className="mb-6 flex flex-wrap items-center gap-2">
        <Badge variant={planVariant} className="capitalize">
          {business.plan ?? "free"}
        </Badge>
        {business.subscription_status ? (
          <Badge variant="outline" className="capitalize">
            {business.subscription_status}
          </Badge>
        ) : null}
        <Badge variant={billing.entitlement.active ? "success" : "warning"}>
          {billing.entitlement.active ? "Entitled" : "Not entitled"} · {billing.entitlement.reason}
        </Badge>
        {billing.trial_ends_at ? (
          <span className="text-xs text-muted-foreground">
            Trial ends {formatDateTime(billing.trial_ends_at, business.timezone)}
          </span>
        ) : null}
        <span className="ml-auto flex items-center gap-1 text-xs">
          <span className="text-muted-foreground">Window</span>
          {WINDOWS.map((option) => (
            <Link
              key={option}
              href={`/ops/tenants/${business.id}?days=${option}`}
              className={
                option === days
                  ? "rounded-md bg-primary px-2 py-1 font-medium text-primary-foreground"
                  : "rounded-md border px-2 py-1 text-muted-foreground hover:text-foreground"
              }
            >
              {option}d
            </Link>
          ))}
        </span>
      </div>

      <div className="space-y-6">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <StatCard
            label="Messages received"
            value={activity.messages_in}
            hint={`Customer → business, last ${days} days`}
          />
          <StatCard
            label="Messages sent"
            value={activity.messages_out}
            hint={`${activity.messages_out_bot} bot · ${activity.messages_out_human} staff, last ${days} days`}
          />
          <StatCard
            label="Bookings"
            value={activity.bookings_all_time.total}
            hint={`${activity.bookings_all_time.confirmed} confirmed · ${activity.bookings_window.total} in window`}
          />
          <StatCard
            label="Booked revenue"
            value={formatMoney(activity.bookings_all_time.revenue_cents, currency)}
            hint={`${formatMoney(activity.bookings_window.revenue_cents, currency)} in window`}
            tone="success"
          />
        </div>

        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <StatCard
            label="Contacts"
            value={activity.contacts.total}
            hint={`${activity.contacts.opted_out} opted out`}
          />
          <StatCard
            label="Outbox backlog"
            value={activity.outbox_backlog.pending}
            hint={`${activity.outbox_backlog.dead} dead · ${activity.outbox_backlog.failed} failed`}
            tone={activity.outbox_backlog.dead > 0 ? "warning" : "default"}
          />
          <StatCard
            label="Meta cost estimate"
            value={formatUsdMicros(usage.total_cost_micros)}
            hint={`${usage.total_messages} priced messages, last ${days} days`}
          />
          <StatCard
            label="Conversations"
            value={activity.conversations.open}
            hint={`${activity.conversations.pending} pending · ${activity.conversations.resolved} resolved`}
          />
        </div>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Message activity</CardTitle>
            <CardDescription>
              Daily inbound and outbound messages over the window (days in UTC).
            </CardDescription>
          </CardHeader>
          <CardContent>
            {activity.daily.length ? (
              <div className="max-h-72 space-y-1 overflow-y-auto pr-1">
                {activity.daily.map((day) => {
                  const max = Math.max(
                    1,
                    ...activity.daily.map((entry) => Math.max(entry.inbound, entry.outbound)),
                  );
                  return (
                    <div key={day.day} className="flex items-center gap-2 text-xs">
                      <span className="w-20 shrink-0 tabular-nums text-muted-foreground">{day.day}</span>
                      <span className="w-24 shrink-0 text-right tabular-nums">{day.inbound} in</span>
                      <span className="h-2 w-1/3 overflow-hidden rounded bg-muted">
                        <span
                          className="block h-full rounded bg-emerald-500"
                          style={{ width: `${(day.inbound / max) * 100}%` }}
                        />
                      </span>
                      <span className="w-24 shrink-0 text-right tabular-nums">{day.outbound} out</span>
                      <span className="h-2 w-1/3 overflow-hidden rounded bg-muted">
                        <span
                          className="block h-full rounded bg-sky-500"
                          style={{ width: `${(day.outbound / max) * 100}%` }}
                        />
                      </span>
                    </div>
                  );
                })}
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">No messages in this window.</p>
            )}
            <p className="mt-3 text-xs text-muted-foreground">
              Window: {formatDateTime(window.from)} → {formatDateTime(window.to)}
            </p>
          </CardContent>
        </Card>

        <div className="grid gap-6 lg:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Usage & cost</CardTitle>
              <CardDescription>
                Messages sent through the Meta Cloud API, grouped by pricing category.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              {!usage.rates_configured ? (
                <Alert variant="warning" title="No Meta rates configured">
                  Set <span className="font-mono">META_RATE_*_USD</span> on the API server to
                  estimate cost. Message counts below are real; costs stay $0 until then.
                </Alert>
              ) : null}
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Category</TableHead>
                    <TableHead className="text-right">Messages</TableHead>
                    <TableHead className="text-right">Rate</TableHead>
                    <TableHead className="text-right">Cost</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {usage.categories.map((category) => (
                    <TableRow key={category.category}>
                      <TableCell className="capitalize">{category.category}</TableCell>
                      <TableCell className="text-right tabular-nums">{category.messages}</TableCell>
                      <TableCell className="text-right tabular-nums">
                        ${Number(category.rate_usd).toFixed(4)}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {formatUsdMicros(category.cost_micros)}
                      </TableCell>
                    </TableRow>
                  ))}
                  <TableRow>
                    <TableCell className="font-medium">Total</TableCell>
                    <TableCell className="text-right font-medium tabular-nums">
                      {usage.total_messages}
                    </TableCell>
                    <TableCell />
                    <TableCell className="text-right font-medium tabular-nums">
                      {formatUsdMicros(usage.total_cost_micros)}
                    </TableCell>
                  </TableRow>
                </TableBody>
              </Table>
              <p className="text-xs text-muted-foreground">{usage.note}</p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Billing</CardTitle>
              <CardDescription>Plan, Stripe linkage and stored payment events.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-2 gap-3 text-sm">
                <div>
                  <p className="text-xs uppercase tracking-wide text-muted-foreground">Plan</p>
                  <p className="font-medium capitalize">{billing.plan}</p>
                </div>
                <div>
                  <p className="text-xs uppercase tracking-wide text-muted-foreground">Status</p>
                  <p className="font-medium capitalize">{billing.subscription_status ?? "none"}</p>
                </div>
                <div>
                  <p className="text-xs uppercase tracking-wide text-muted-foreground">Stripe customer</p>
                  <p className="font-medium">{billing.stripe_customer_linked ? "Linked" : "Not linked"}</p>
                </div>
                <div>
                  <p className="text-xs uppercase tracking-wide text-muted-foreground">Stripe subscription</p>
                  <p className="font-medium">{billing.stripe_subscription_linked ? "Linked" : "Not linked"}</p>
                </div>
              </div>
              {billing.events.length ? (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Event</TableHead>
                      <TableHead className="text-right">Amount</TableHead>
                      <TableHead>When</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {billing.events.map((event, index) => (
                      <TableRow key={`${event.type}-${event.object_id ?? index}-${event.created_at}`}>
                        <TableCell className="text-xs">{event.type}</TableCell>
                        <TableCell className="text-right text-xs tabular-nums">
                          {event.amount_cents === null || event.amount_cents === undefined
                            ? "—"
                            : formatMoney(event.amount_cents, event.currency ?? "USD")}
                        </TableCell>
                        <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
                          {formatDateTime(event.created_at)}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              ) : (
                <p className="text-sm text-muted-foreground">
                  No Stripe events stored yet for this tenant.
                </p>
              )}
            </CardContent>
          </Card>
        </div>

        <TenantPlanCard
          businessId={business.id}
          plan={billing.plan}
          subscriptionStatus={billing.subscription_status}
          trialEndsAt={billing.trial_ends_at}
        />

        <div className="grid gap-6 lg:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Outbox</CardTitle>
              <CardDescription>Queued WhatsApp sends in the window and right now.</CardDescription>
            </CardHeader>
            <CardContent>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Status</TableHead>
                    <TableHead className="text-right">In window</TableHead>
                    <TableHead className="text-right">Backlog now</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {OUTBOX_STATUSES.map((status) => (
                    <TableRow key={status}>
                      <TableCell className="capitalize">{status}</TableCell>
                      <TableCell className="text-right tabular-nums">
                        {activity.outbox_window[status] ?? 0}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {activity.outbox_backlog[status] ?? 0}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Team & assets</CardTitle>
              <CardDescription>Logins with access to this tenant.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              {team.length ? (
                team.map((member) => (
                  <div key={member.user_id} className="flex items-center justify-between gap-3 text-sm">
                    <div className="min-w-0">
                      <p className="truncate font-medium">{member.email}</p>
                      <p className="text-xs text-muted-foreground">{member.name || "No name"}</p>
                    </div>
                    <Badge variant={member.role === "owner" ? "default" : "outline"} className="capitalize">
                      {member.role}
                    </Badge>
                  </div>
                ))
              ) : (
                <p className="text-sm text-muted-foreground">No members.</p>
              )}
              <div className="flex flex-wrap gap-1 border-t pt-3">
                <Badge variant="outline">{assets.templates} templates</Badge>
                <Badge variant="outline">{assets.knowledge_entries} knowledge</Badge>
                <Badge variant="outline">{assets.flows} flows</Badge>
                <Badge variant="outline">{assets.canned_responses} canned replies</Badge>
              </div>
            </CardContent>
          </Card>
        </div>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Broadcasts & contacts</CardTitle>
            <CardDescription>Campaign delivery and audience size.</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
            <p>
              <span className="block text-xs uppercase tracking-wide text-muted-foreground">
                Campaigns
              </span>
              {activity.broadcasts.total}
            </p>
            <p>
              <span className="block text-xs uppercase tracking-wide text-muted-foreground">
                Recipients sent
              </span>
              {activity.broadcasts.recipients_sent}
            </p>
            <p>
              <span className="block text-xs uppercase tracking-wide text-muted-foreground">
                Recipients failed
              </span>
              {activity.broadcasts.recipients_failed}
            </p>
            <p>
              <span className="block text-xs uppercase tracking-wide text-muted-foreground">
                Recipients skipped
              </span>
              {activity.broadcasts.recipients_skipped}
            </p>
          </CardContent>
        </Card>
      </div>
    </>
  );
}
