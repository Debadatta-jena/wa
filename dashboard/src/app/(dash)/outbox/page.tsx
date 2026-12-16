import type { Metadata } from "next";
import Link from "next/link";

import { PageHeader } from "@/components/page-header";
import { Pagination } from "@/components/pagination";
import { RetryJobButton } from "@/components/retry-job-button";
import { Alert } from "@/components/ui/alert";
import { Badge, type BadgeProps } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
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
import { businessTimezone, getPrimaryBusiness } from "@/lib/data";
import { formatDateTime } from "@/lib/format";
import { PAGE_SIZE, pageFrom, pageOffset, paginationHref } from "@/lib/pagination";
import type { OutboxJob } from "@/lib/types";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Outbox",
};

interface PageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

const STATUSES = ["pending", "sending", "sent", "dead"] as const;
type TabStatus = (typeof STATUSES)[number];

function first(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) return value[0];
  return value;
}

function isTabStatus(value: string): value is TabStatus {
  return (STATUSES as readonly string[]).includes(value);
}

function statusVariant(status: string): NonNullable<BadgeProps["variant"]> {
  switch (status) {
    case "sent":
      return "success";
    case "pending":
    case "sending":
      return "warning";
    case "dead":
      return "destructive";
    default:
      return "outline";
  }
}

export default async function OutboxPage({ searchParams }: PageProps) {
  const params = await searchParams;
  const rawStatus = first(params.status);
  const status = rawStatus && isTabStatus(rawStatus) ? rawStatus : null;
  const page = pageFrom(params.page);

  const { business, reachable, error } = await getPrimaryBusiness();

  if (!business) {
    return (
      <>
        <PageHeader title="Outbox" description="Outbound delivery queue." />
        <Alert variant={reachable ? "warning" : "error"} title={reachable ? "No business found" : "API unreachable"}>
          {reachable ? "Create a business through the admin API to see the outbox." : error ?? "Could not reach the API server."}
        </Alert>
      </>
    );
  }

  const tz = businessTimezone(business);
  const query = new URLSearchParams({
    limit: String(PAGE_SIZE + 1),
    offset: String(pageOffset(page)),
  });
  if (status) query.set("status", status);
  const result = await apiGet<OutboxJob[]>(`/admin/outbox?${query.toString()}`);
  const rows = result.ok ? result.data : [];
  const hasMore = rows.length > PAGE_SIZE;
  const jobs = hasMore ? rows.slice(0, PAGE_SIZE) : rows;

  const tabs: Array<{ key: TabStatus | null; label: string }> = [
    { key: null, label: "All" },
    ...STATUSES.map((value) => ({ key: value, label: value })),
  ];

  return (
    <>
      <PageHeader
        title="Outbox"
        description="Every outbound WhatsApp message goes through this durable queue."
        actions={
          <Link
            href={paginationHref("/outbox", { status: status ?? undefined }, page)}
            className={buttonVariants({ variant: "outline", size: "sm" })}
          >
            Refresh
          </Link>
        }
      />

      {!result.ok ? (
        <Alert variant="error" title="Could not load the outbox" className="mb-5">
          {result.error}
        </Alert>
      ) : null}

      <div className="mb-4 flex flex-wrap items-center gap-2">
        {tabs.map((tab) => {
          const active = status === tab.key;
          const href = tab.key ? `/outbox?status=${tab.key}` : "/outbox";
          return (
            <Link
              key={tab.label}
              href={href}
              aria-current={active ? "page" : undefined}
              className={buttonVariants({ variant: active ? "default" : "outline", size: "sm" })}
            >
              <span className="capitalize">{tab.label}</span>
            </Link>
          );
        })}
      </div>

      {jobs.length === 0 ? (
        <EmptyState
          title={result.ok ? "No jobs in this state" : "Outbox unavailable"}
          description={
            result.ok
              ? "Queued and delivered messages will appear here. Try another status tab."
              : result.error
          }
        />
      ) : (
        <>
          <Card className="hidden md:block">
            <CardContent className="p-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Job</TableHead>
                    <TableHead>Recipient</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Attempts</TableHead>
                    <TableHead>Last error</TableHead>
                    <TableHead>Created</TableHead>
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {jobs.map((job) => (
                    <TableRow key={job.id}>
                      <TableCell>
                        <span className="font-medium">#{job.id}</span>
                        <span className="ml-2 text-xs text-muted-foreground">{job.kind}</span>
                      </TableCell>
                      <TableCell className="whitespace-nowrap">{job.to_phone}</TableCell>
                      <TableCell>
                        <Badge variant={statusVariant(job.status)} className="capitalize">
                          {job.status}
                        </Badge>
                      </TableCell>
                      <TableCell className="tabular-nums">{job.attempts ?? 0}</TableCell>
                      <TableCell>
                        {job.last_error ? (
                          <span
                            className="block max-w-[16rem] truncate text-xs text-red-600 dark:text-red-400"
                            title={job.last_error}
                          >
                            {job.last_error}
                          </span>
                        ) : (
                          <span className="text-xs text-muted-foreground">—</span>
                        )}
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
                        {formatDateTime(job.created_at, tz)}
                        {job.sent_at ? (
                          <span className="block">sent {formatDateTime(job.sent_at, tz)}</span>
                        ) : null}
                      </TableCell>
                      <TableCell className="text-right">
                        {job.status === "dead" ? (
                          <RetryJobButton jobId={job.id} />
                        ) : (
                          <span className="text-xs text-muted-foreground">—</span>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>

          <div className="space-y-3 md:hidden">
            {jobs.map((job) => (
              <Card key={job.id}>
                <CardContent className="space-y-3 p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="font-medium">
                        #{job.id} <span className="text-xs font-normal text-muted-foreground">{job.kind}</span>
                      </p>
                      <p className="text-sm">{job.to_phone}</p>
                    </div>
                    <Badge variant={statusVariant(job.status)} className="capitalize">
                      {job.status}
                    </Badge>
                  </div>
                  {job.last_error ? (
                    <p className="break-words rounded-md bg-red-50 px-2 py-1 text-xs text-red-700 dark:bg-red-950/40 dark:text-red-300">
                      {job.last_error}
                    </p>
                  ) : null}
                  <div className="grid grid-cols-2 gap-2 text-xs">
                    <div>
                      <p className="text-muted-foreground">Attempts</p>
                      <p className="tabular-nums">{job.attempts ?? 0}</p>
                    </div>
                    <div>
                      <p className="text-muted-foreground">Created</p>
                      <p>{formatDateTime(job.created_at, tz)}</p>
                    </div>
                  </div>
                  {job.status === "dead" ? (
                    <div className="flex justify-end">
                      <RetryJobButton jobId={job.id} />
                    </div>
                  ) : null}
                </CardContent>
              </Card>
            ))}
          </div>

          <Pagination
            page={page}
            hasMore={hasMore}
            pathname="/outbox"
            params={params}
          />
        </>
      )}
    </>
  );
}
