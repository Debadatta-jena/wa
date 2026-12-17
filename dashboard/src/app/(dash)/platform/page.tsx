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
import { apiRequest } from "@/lib/api";
import { isPlatformAdmin, requireSession } from "@/lib/auth";
import { formatDateTime, formatMoney } from "@/lib/format";
import type { PlatformOverview } from "@/lib/types";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Platform",
};

const PLAN_TONE: Record<string, "default" | "success" | "warning" | "outline"> = {
  free: "outline",
  trial: "warning",
  starter: "default",
  pro: "success",
  business: "success",
};

export default async function PlatformPage() {
  const session = await requireSession();
  // Not a tenant role: only addresses listed in PLATFORM_ADMIN_EMAILS.
  if (!isPlatformAdmin(session)) notFound();

  const result = await apiRequest<PlatformOverview>("/admin/platform/overview", {
    auth: "key",
  });

  return (
    <>
      <PageHeader
        title="Platform"
        description="SaaS operator view across every tenant and account. Read-only; tenant data stays in each business's own dashboard."
        actions={
          <Link href="/platform" className={buttonVariants({ variant: "outline", size: "sm" })}>
            Refresh
          </Link>
        }
      />

      {!result.ok ? (
        <Alert variant="error" title="Could not load the platform overview">
          {result.error}
          {result.status === 500 ? (
            <> Set <span className="font-mono">DASHBOARD_KEY</span> to the platform admin key.</>
          ) : null}
        </Alert>
      ) : (
        <PlatformContent overview={result.data} />
      )}
    </>
  );
}

function PlatformContent({ overview }: { overview: PlatformOverview }) {
  const { totals, plan_counts: planCounts, businesses, users } = overview;

  return (
    <div className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Tenants" value={totals.businesses} hint="Businesses on the platform" />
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
        <StatCard label="Contacts" value={totals.contacts} hint="Customer records across tenants" />
        <StatCard label="Messages" value={totals.messages} hint="Stored conversations" />
        <StatCard
          label="Outbox pending"
          value={totals.outbox_pending}
          hint="Queued sends waiting on the worker"
          tone={totals.outbox_pending > 100 ? "warning" : "default"}
        />
        <StatCard
          label="Outbox dead"
          value={totals.outbox_dead}
          hint="Failed sends needing retry"
          tone={totals.outbox_dead > 0 ? "warning" : "default"}
        />
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
          Plans
        </span>
        {planCounts.length ? (
          planCounts.map((entry) => (
            <Badge key={entry.plan} variant={PLAN_TONE[entry.plan] ?? "outline"} className="capitalize">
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
            Every business, its plan and activity. Open the public chat from the slug.
          </CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Business</TableHead>
                <TableHead>Plan</TableHead>
                <TableHead>Members</TableHead>
                <TableHead>Bookings</TableHead>
                <TableHead>Revenue</TableHead>
                <TableHead>Contacts</TableHead>
                <TableHead>Created</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {businesses.map((business) => (
                <TableRow key={business.id}>
                  <TableCell>
                    <p className="font-medium">{business.name}</p>
                    <p className="text-xs text-muted-foreground">
                      #{business.id}
                      {business.slug ? (
                        <>
                          {" · "}
                          <a
                            href={`/chat/${business.slug}`}
                            target="_blank"
                            rel="noreferrer"
                            className="underline-offset-2 hover:underline"
                          >
                            {business.slug}
                          </a>
                        </>
                      ) : null}
                    </p>
                  </TableCell>
                  <TableCell>
                    <Badge
                      variant={PLAN_TONE[String(business.plan ?? "free")] ?? "outline"}
                      className="capitalize"
                    >
                      {business.plan ?? "free"}
                    </Badge>
                    {business.subscription_status ? (
                      <p className="mt-1 text-[11px] capitalize text-muted-foreground">
                        {business.subscription_status}
                      </p>
                    ) : null}
                  </TableCell>
                  <TableCell className="tabular-nums">{business.members}</TableCell>
                  <TableCell className="tabular-nums">{business.bookings}</TableCell>
                  <TableCell className="tabular-nums">
                    {formatMoney(business.revenue_cents, business.currency ?? "USD")}
                  </TableCell>
                  <TableCell className="tabular-nums">{business.contacts}</TableCell>
                  <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
                    {formatDateTime(business.created_at)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Accounts</CardTitle>
          <CardDescription>Logins and which tenants they can access.</CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Email</TableHead>
                <TableHead>Name</TableHead>
                <TableHead>Memberships</TableHead>
                <TableHead>Joined</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {users.map((user) => (
                <TableRow key={user.id}>
                  <TableCell className="font-medium">{user.email}</TableCell>
                  <TableCell className="text-muted-foreground">{user.name || "—"}</TableCell>
                  <TableCell>
                    {user.memberships.length ? (
                      <div className="flex flex-wrap gap-1">
                        {user.memberships.map((member) => (
                          <Badge key={member.business_id} variant="outline">
                            {member.business_name} · {member.role}
                          </Badge>
                        ))}
                      </div>
                    ) : (
                      <span className="text-xs text-muted-foreground">No memberships</span>
                    )}
                  </TableCell>
                  <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
                    {formatDateTime(user.created_at)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <p className="text-xs text-muted-foreground">
        Booked revenue counts confirmed appointments at their service price. Access is limited to
        addresses in <span className="font-mono">PLATFORM_ADMIN_EMAILS</span>; API calls use the
        platform admin key server-side.
      </p>
    </div>
  );
}
