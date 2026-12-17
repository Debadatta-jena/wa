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
import { apiRequest } from "@/lib/api";
import { getPlatformOverview } from "@/lib/platform";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "System health",
};

interface Healthz {
  ok: boolean;
  uptime?: number;
}

export default async function OpsHealthPage() {
  const [health, overview] = await Promise.all([
    apiRequest<Healthz>("/healthz", { auth: "none", timeoutMs: 4000 }),
    getPlatformOverview(),
  ]);

  const apiUp = health.ok && health.data?.ok === true;
  const service = overview.ok ? overview.data.service : null;
  const totals = overview.ok ? overview.data.totals : null;
  const businesses = overview.ok ? overview.data.businesses : [];
  const withBacklog = businesses
    .filter((business) => business.outbox_pending > 0 || business.outbox_dead > 0)
    .sort((a, b) => b.outbox_dead - a.outbox_dead || b.outbox_pending - a.outbox_pending);

  return (
    <>
      <PageHeader
        title="System health"
        description="API reachability, WhatsApp sending mode and outbox backlog. Live Graph API and multi-AZ checks are not possible from this environment."
      />

      <div className="space-y-6">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <StatCard
            label="Booking API"
            value={apiUp ? "Online" : "Unreachable"}
            hint={
              apiUp && health.ok && health.data.uptime !== undefined
                ? `Uptime ${Math.floor(health.data.uptime / 60)}m`
                : health.ok
                  ? "Health check did not report ok"
                  : health.error
            }
            tone={apiUp ? "success" : "warning"}
          />
          <StatCard
            label="WhatsApp sending"
            value={service?.whatsapp_configured ? "Live" : "Demo"}
            hint={
              service?.whatsapp_configured
                ? "WA_TOKEN is configured"
                : "No WA_TOKEN: replies are logged, not delivered"
            }
            tone={service?.whatsapp_configured ? "success" : "warning"}
          />
          <StatCard
            label="Outbox pending"
            value={totals?.outbox_pending ?? 0}
            hint="Queued sends waiting on the worker"
            tone={(totals?.outbox_pending ?? 0) > 100 ? "warning" : "default"}
          />
          <StatCard
            label="Outbox dead"
            value={totals?.outbox_dead ?? 0}
            hint="Failed permanently; retry from the tenant Outbox"
            tone={(totals?.outbox_dead ?? 0) > 0 ? "warning" : "default"}
          />
        </div>

        {service && !service.whatsapp_configured ? (
          <Alert variant="warning" title="Demo mode">
            The API is running without <span className="font-mono">WA_TOKEN</span>, so outbound
            WhatsApp messages are logged instead of delivered. Numbers above still reflect real
            stored data.
          </Alert>
        ) : null}
        {service && !service.webhook_signature_verified ? (
          <Alert variant="warning" title="Webhook signatures are not verified">
            <span className="font-mono">APP_SECRET</span> is not set. This is only acceptable for
            local testing; Meta webhooks must be verified in production.
          </Alert>
        ) : null}
        {!overview.ok ? (
          <Alert variant="error" title="Could not load outbox data">
            {overview.error}
          </Alert>
        ) : null}

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Tenants with an outbox backlog</CardTitle>
            <CardDescription>
              Pending or permanently failed sends, worst first. Open a tenant to inspect its Outbox
              page.
            </CardDescription>
          </CardHeader>
          <CardContent className="p-0">
            {withBacklog.length ? (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Business</TableHead>
                    <TableHead className="text-right">Pending</TableHead>
                    <TableHead className="text-right">Dead</TableHead>
                    <TableHead>State</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {withBacklog.map((business) => (
                    <TableRow key={business.id}>
                      <TableCell>
                        <Link
                          href={`/ops/tenants/${business.id}`}
                          className="font-medium underline-offset-2 hover:underline"
                        >
                          {business.name}
                        </Link>
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{business.outbox_pending}</TableCell>
                      <TableCell className="text-right tabular-nums">{business.outbox_dead}</TableCell>
                      <TableCell>
                        {business.outbox_dead > 0 ? (
                          <Badge variant="warning">Needs retry</Badge>
                        ) : (
                          <Badge variant="outline">Draining</Badge>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            ) : (
              <p className="px-5 pb-5 text-sm text-muted-foreground">
                No tenant has pending or dead outbox jobs.
              </p>
            )}
          </CardContent>
        </Card>

        <p className="text-xs text-muted-foreground">
          This page reads <span className="font-mono">/healthz</span> and the platform overview. It
          does not call Meta&apos;s Graph API (no credentials in this environment), and multi-AZ
          failover, soak tests and throughput targets remain unverified.
        </p>
      </div>
    </>
  );
}
