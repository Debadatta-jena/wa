import type { Metadata } from "next";
import Link from "next/link";

import { PageHeader } from "@/components/page-header";
import { StatCard } from "@/components/stat-card";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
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
import { formatDateTime, formatMoney, formatUsdMicros, relativeTime } from "@/lib/format";
import { getPlatformOverview } from "@/lib/platform";
import type { PlatformBusiness, PlatformOverview } from "@/lib/types";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Platform overview",
};

const PLAN_TONE: Record<string, "default" | "success" | "warning" | "outline"> = {
  free: "outline",
  trial: "warning",
  starter: "default",
  pro: "success",
};

function planVariant(plan: string | null | undefined) {
  return PLAN_TONE[String(plan ?? "free")] ?? "outline";
}

export default async function OpsOverviewPage() {
  const result = await getPlatformOverview();

  return (
    <>
      <PageHeader
        title="Overview"
        description="Every client business, its activity and the platform's health at a glance."
      />
      {!result.ok ? (
        <Alert variant="error" title="Could not load the platform overview">
          {result.error}
          {result.status === 500 ? (
            <>
              {" "}Set <span className="font-mono">DASHBOARD_KEY</span> to the platform admin key.
            </>
          ) : null}
        </Alert>
      ) : (
        <OverviewContent data={result.data} />
      )}
    </>
  );
}

function OverviewContent({ data }: { data: PlatformOverview }) {
  const { totals, plan_counts: planCounts, businesses } = data;
  const mostActive = [...businesses]
    .sort((a, b) => b.messages - a.messages)
    .slice(0, 5);

  return (
    <div className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Tenants" value={totals.businesses} hint="Client businesses on the platform" />
        <StatCard label="Accounts" value={totals.users} hint="Users with a login" />
        <StatCard label="Bookings" value={totals.bookings} hint="Across every tenant" />
        <StatCard
          label="Booked revenue"
          value={formatMoney(totals.revenue_cents)}
          hint="Confirmed appointments, all time"
          tone="success"
        />
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard
          label="Messages received"
          value={totals.messages_in}
          hint="Customer → business"
        />
        <StatCard
          label="Messages sent"
          value={totals.messages_out}
          hint="Bot, staff and templates"
        />
        <StatCard
          label="Meta cost estimate"
          value={formatUsdMicros(totals.cost_micros)}
          hint="From configured rates; verify before invoicing"
        />
        <StatCard
          label="Outbox backlog"
          value={totals.outbox_pending}
          hint={`${totals.outbox_dead} failed permanently`}
          tone={totals.outbox_dead > 0 ? "warning" : "default"}
        />
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Plans</span>
        {planCounts.length ? (
          planCounts.map((entry) => (
            <Badge key={entry.plan} variant={planVariant(entry.plan)} className="capitalize">
              {entry.plan}: {entry.count}
            </Badge>
          ))
        ) : (
          <span className="text-sm text-muted-foreground">No tenants yet</span>
        )}
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Tenants</CardTitle>
          <CardDescription>
            Client businesses with their plan, message volume and booked revenue.
          </CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Business</TableHead>
                <TableHead>Plan</TableHead>
                <TableHead>Members</TableHead>
                <TableHead>Messages in / out</TableHead>
                <TableHead>Bookings</TableHead>
                <TableHead>Revenue</TableHead>
                <TableHead>Outbox</TableHead>
                <TableHead>Last message</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {businesses.map((business) => (
                <TableRow key={business.id}>
                  <TableCell>
                    <Link
                      href={`/ops/tenants/${business.id}`}
                      className="font-medium underline-offset-2 hover:underline"
                    >
                      {business.name}
                    </Link>
                    <p className="text-xs text-muted-foreground">
                      #{business.id}
                      {business.slug ? ` · ${business.slug}` : ""}
                    </p>
                  </TableCell>
                  <TableCell>
                    <Badge variant={planVariant(business.plan)} className="capitalize">
                      {business.plan ?? "free"}
                    </Badge>
                    {business.subscription_status ? (
                      <p className="mt-1 text-[11px] capitalize text-muted-foreground">
                        {business.subscription_status}
                      </p>
                    ) : null}
                  </TableCell>
                  <TableCell className="tabular-nums">{business.members}</TableCell>
                  <TableCell className="tabular-nums">
                    {business.messages_in} / {business.messages_out}
                  </TableCell>
                  <TableCell className="tabular-nums">{business.bookings}</TableCell>
                  <TableCell className="tabular-nums">
                    {formatMoney(business.revenue_cents, business.currency ?? "USD")}
                  </TableCell>
                  <TableCell className="tabular-nums">
                    {business.outbox_pending}
                    {business.outbox_dead > 0 ? (
                      <span className="ml-1 text-amber-600">({business.outbox_dead} dead)</span>
                    ) : null}
                  </TableCell>
                  <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
                    {business.last_message_at ? relativeTime(business.last_message_at) : "—"}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Most active tenants</CardTitle>
            <CardDescription>By stored messages, all time.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {mostActive.length ? (
              mostActive.map((business: PlatformBusiness) => (
                <div key={business.id} className="flex items-center justify-between gap-3 text-sm">
                  <Link
                    href={`/ops/tenants/${business.id}`}
                    className="truncate font-medium underline-offset-2 hover:underline"
                  >
                    {business.name}
                  </Link>
                  <span className="shrink-0 tabular-nums text-muted-foreground">
                    {business.messages_in} in · {business.messages_out} out
                  </span>
                </div>
              ))
            ) : (
              <p className="text-sm text-muted-foreground">No tenants yet.</p>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Generated</CardTitle>
            <CardDescription>Snapshot from the booking API.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            <p className="text-muted-foreground">{formatDateTime(data.generated_at)}</p>
            <p className="text-xs text-muted-foreground">
              Operator access is limited to{" "}
              <span className="font-mono">PLATFORM_ADMIN_EMAILS</span>; API calls use the platform
              admin key server-side. Costs are estimates from configured Meta rates.
            </p>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
