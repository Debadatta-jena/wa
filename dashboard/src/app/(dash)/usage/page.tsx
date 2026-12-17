import type { Metadata } from "next";

import { PageHeader } from "@/components/page-header";
import { StatCard } from "@/components/stat-card";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { apiGet } from "@/lib/api";
import { businessTimezone, getPrimaryBusiness } from "@/lib/data";
import { formatDateTime } from "@/lib/format";
import type { UsageSummary } from "@/lib/types";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Usage & costs",
};

function formatUsdMicros(micros: number): string {
  const amount = (Number.isFinite(micros) ? micros : 0) / 1_000_000;
  try {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: "USD",
      minimumFractionDigits: 2,
      maximumFractionDigits: 4,
    }).format(amount);
  } catch {
    return `USD ${amount.toFixed(4)}`;
  }
}

export default async function UsagePage() {
  const { business, reachable, error } = await getPrimaryBusiness();
  if (!business) {
    return (
      <>
        <PageHeader title="Usage & costs" description="Estimated Meta messaging cost per category." />
        <Alert variant={reachable ? "warning" : "error"} title={reachable ? "No business found" : "API unreachable"}>
          {reachable
            ? "Create a business through the admin API to track usage."
            : error ?? "Could not reach the API server."}
        </Alert>
      </>
    );
  }

  const result = await apiGet<UsageSummary>(`/admin/businesses/${business.id}/usage`);
  const tz = businessTimezone(business);

  return (
    <>
      <PageHeader
        title="Usage & costs"
        description="Messages sent through the Meta Cloud API in the last 30 days, grouped by pricing category."
      />

      {!result.ok ? (
        <Alert variant={result.notFound ? "warning" : "error"} title="Could not load usage">
          {result.notFound
            ? "Usage reporting needs the latest booking bot server."
            : result.error}
        </Alert>
      ) : (
        <UsageContent summary={result.data} tz={tz} />
      )}
    </>
  );
}

function UsageContent({ summary, tz }: { summary: UsageSummary; tz?: string | null }) {
  const currency = summary.currency || "USD";
  return (
    <div className="space-y-6">
      {!summary.rates_configured ? (
        <Alert variant="warning" title="No rate card configured">
          Costs are shown as zero because no per-message rates are set. Set{" "}
          <span className="font-mono">META_RATE_MARKETING_USD</span>,{" "}
          <span className="font-mono">META_RATE_UTILITY_USD</span>,{" "}
          <span className="font-mono">META_RATE_AUTHENTICATION_USD</span> and{" "}
          <span className="font-mono">META_RATE_SERVICE_USD</span> in the server environment using the
          current Meta rate card for your country. Message counts are still tracked.
        </Alert>
      ) : null}

      <div className="grid gap-4 sm:grid-cols-3">
        <StatCard
          label="Estimated cost"
          value={formatUsdMicros(summary.total_cost_micros)}
          hint={`${currency} · last 30 days`}
        />
        <StatCard
          label="Messages sent"
          value={summary.total_messages}
          hint="Only successful non-demo sends are counted"
        />
        <StatCard
          label="Window"
          value={`${formatDateTime(summary.from, tz).split(",")[0]} – ${formatDateTime(summary.to, tz).split(",")[0]}`}
          hint="From / to timestamps"
        />
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">By category</CardTitle>
          <CardDescription>{summary.note}</CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Category</TableHead>
                <TableHead>Messages</TableHead>
                <TableHead>Configured rate</TableHead>
                <TableHead className="text-right">Estimated cost</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {summary.categories.map((item) => (
                <TableRow key={item.category}>
                  <TableCell>
                    <Badge variant="outline" className="capitalize">
                      {item.category}
                    </Badge>
                  </TableCell>
                  <TableCell className="tabular-nums">{item.messages}</TableCell>
                  <TableCell className="tabular-nums text-muted-foreground">
                    {formatUsdMicros(Math.round(item.rate_usd * 1_000_000))} / message
                  </TableCell>
                  <TableCell className="text-right font-medium tabular-nums">
                    {formatUsdMicros(item.cost_micros)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
