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
import { formatDateTime, formatMoney } from "@/lib/format";
import { getPlatformBilling } from "@/lib/platform";
import type { PlatformBilling } from "@/lib/types";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Billing",
};

const PLAN_TONE: Record<string, "default" | "success" | "warning" | "outline"> = {
  free: "outline",
  trial: "warning",
  starter: "default",
  pro: "success",
};

export default async function OpsBillingPage() {
  const result = await getPlatformBilling();

  return (
    <>
      <PageHeader
        title="Billing"
        description="Subscription state of every client tenant and the payment events recorded from Stripe."
      />
      {!result.ok ? (
        <Alert variant="error" title="Could not load billing">
          {result.error}
        </Alert>
      ) : (
        <BillingContent data={result.data} />
      )}
    </>
  );
}

function BillingContent({ data }: { data: PlatformBilling }) {
  const { tenants, invoice_totals: invoiceTotals, status_counts: statusCounts, plan_counts: planCounts } = data;
  const linked = tenants.filter((tenant) => tenant.stripe_subscription_linked).length;
  const entitled = tenants.filter((tenant) => tenant.entitlement.active).length;

  return (
    <div className="space-y-6">
      {!data.stripe_configured ? (
        <Alert variant="warning" title="Stripe is not configured on this deployment">
          Set <span className="font-mono">STRIPE_SECRET_KEY</span>,{" "}
          <span className="font-mono">STRIPE_PRICE_ID</span> and{" "}
          <span className="font-mono">STRIPE_WEBHOOK_SECRET</span> to take payments. Plan and trial
          status below is real; invoice amounts appear only from actual Stripe webhook events.
        </Alert>
      ) : null}

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Tenants" value={tenants.length} hint="Client businesses" />
        <StatCard label="Entitled" value={entitled} hint="Active, trialing or in trial" />
        <StatCard
          label="Stripe linked"
          value={linked}
          hint="Tenants with a subscription id"
          tone={linked === 0 ? "warning" : "success"}
        />
        <StatCard
          label="Trials ending ≤7d"
          value={data.trial_ending_soon}
          hint="Follow up before they lapse"
          tone={data.trial_ending_soon > 0 ? "warning" : "default"}
        />
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Plans</span>
        {planCounts.map((entry) => (
          <Badge key={entry.plan} variant={PLAN_TONE[entry.plan] ?? "outline"} className="capitalize">
            {entry.plan}: {entry.count}
          </Badge>
        ))}
        <span className="ml-4 text-xs font-medium uppercase tracking-wide text-muted-foreground">
          Statuses
        </span>
        {statusCounts.map((entry) => (
          <Badge key={entry.status} variant="outline" className="capitalize">
            {entry.status}: {entry.count}
          </Badge>
        ))}
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Invoiced by currency</CardTitle>
          <CardDescription>
            Sums of the stored Stripe invoice events. Nothing is estimated here.
          </CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          {invoiceTotals.length ? (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Currency</TableHead>
                  <TableHead className="text-right">Paid</TableHead>
                  <TableHead className="text-right">Failed</TableHead>
                  <TableHead className="text-right">Events</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {invoiceTotals.map((row) => (
                  <TableRow key={row.currency}>
                    <TableCell className="font-medium">{row.currency}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {formatMoney(row.paid_cents, row.currency)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {formatMoney(row.failed_cents, row.currency)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{row.events}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : (
            <p className="px-5 pb-5 text-sm text-muted-foreground">
              No Stripe invoice events stored yet.
            </p>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Tenant subscriptions</CardTitle>
          <CardDescription>Plan, status, trial and Stripe linkage per client.</CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Business</TableHead>
                <TableHead>Plan</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Entitlement</TableHead>
                <TableHead>Stripe</TableHead>
                <TableHead>Trial ends</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {tenants.map((tenant) => (
                <TableRow key={tenant.id}>
                  <TableCell>
                    <Link
                      href={`/ops/tenants/${tenant.id}`}
                      className="font-medium underline-offset-2 hover:underline"
                    >
                      {tenant.name}
                    </Link>
                    <p className="text-xs text-muted-foreground">#{tenant.id}</p>
                  </TableCell>
                  <TableCell>
                    <Badge variant={PLAN_TONE[String(tenant.plan ?? "free")] ?? "outline"} className="capitalize">
                      {tenant.plan ?? "free"}
                    </Badge>
                  </TableCell>
                  <TableCell className="capitalize">{tenant.subscription_status ?? "none"}</TableCell>
                  <TableCell>
                    <Badge variant={tenant.entitlement.active ? "success" : "warning"}>
                      {tenant.entitlement.active ? "Active" : "Inactive"}
                    </Badge>
                    <p className="mt-1 text-[11px] text-muted-foreground">
                      {tenant.entitlement.reason}
                      {tenant.entitlement.trial_days_left !== undefined
                        ? ` · ${tenant.entitlement.trial_days_left}d left`
                        : ""}
                    </p>
                  </TableCell>
                  <TableCell>
                    {tenant.stripe_subscription_linked ? (
                      <Badge variant="success">Linked</Badge>
                    ) : (
                      <Badge variant="outline">Not linked</Badge>
                    )}
                  </TableCell>
                  <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
                    {tenant.trial_ends_at ? formatDateTime(tenant.trial_ends_at) : "—"}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Recent billing events</CardTitle>
          <CardDescription>Latest Stripe events stored by the webhook.</CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          {data.events.length ? (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Tenant</TableHead>
                  <TableHead>Event</TableHead>
                  <TableHead>Object</TableHead>
                  <TableHead className="text-right">Amount</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>When</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.events.map((event) => (
                  <TableRow key={event.id}>
                    <TableCell>
                      {event.business_id ? (
                        <Link
                          href={`/ops/tenants/${event.business_id}`}
                          className="underline-offset-2 hover:underline"
                        >
                          {event.business_name ?? `#${event.business_id}`}
                        </Link>
                      ) : (
                        <span className="text-muted-foreground">Unlinked</span>
                      )}
                    </TableCell>
                    <TableCell className="text-xs">{event.type}</TableCell>
                    <TableCell className="font-mono text-xs text-muted-foreground">
                      {event.object_id ?? "—"}
                    </TableCell>
                    <TableCell className="text-right text-xs tabular-nums">
                      {event.amount_cents === null || event.amount_cents === undefined
                        ? "—"
                        : formatMoney(event.amount_cents, event.currency ?? "USD")}
                    </TableCell>
                    <TableCell className="text-xs">{event.status ?? "—"}</TableCell>
                    <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
                      {formatDateTime(event.created_at)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : (
            <p className="px-5 pb-5 text-sm text-muted-foreground">No billing events yet.</p>
          )}
        </CardContent>
      </Card>

      <p className="text-xs text-muted-foreground">{data.note}</p>
    </div>
  );
}
