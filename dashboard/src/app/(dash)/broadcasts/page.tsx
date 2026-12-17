import type { Metadata } from "next";
import Link from "next/link";

import { BroadcastForm } from "@/components/broadcast-form";
import { CancelBroadcastButton } from "@/components/cancel-broadcast-button";
import { PageHeader } from "@/components/page-header";
import { Pagination } from "@/components/pagination";
import { Alert } from "@/components/ui/alert";
import { Badge, type BadgeProps } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { apiGet, qs } from "@/lib/api";
import { businessTimezone, getPrimaryBusiness, getTags } from "@/lib/data";
import { formatDateTime } from "@/lib/format";
import { PAGE_SIZE, pageFrom, pageOffset, paginationHref } from "@/lib/pagination";
import type { Broadcast, BroadcastRecipient, MessageTemplate, SegmentSummary } from "@/lib/types";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Broadcasts",
};

interface PageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function statusVariant(status: string): NonNullable<BadgeProps["variant"]> {
  switch (status) {
    case "finished":
    case "sent":
      return "success";
    case "queued":
    case "sending":
      return "warning";
    case "failed":
      return "destructive";
    default:
      return "outline";
  }
}

function firstName(broadcast: Broadcast): string {
  const name = broadcast.name?.trim();
  return name ? name : broadcast.template_name;
}

/** Human summary of the stored audience JSON, tolerant of older rows. */
function describeAudience(broadcast: Broadcast): string | null {
  if (!broadcast.audience) return null;
  try {
    const parsed = JSON.parse(broadcast.audience) as {
      type?: string;
      tags?: unknown;
      count?: unknown;
    };
    if (parsed?.type === "tags" && Array.isArray(parsed.tags)) {
      return `tags: ${parsed.tags.join(", ")}`;
    }
    if (parsed?.type === "phones") return `${Number(parsed.count) || 0} specific numbers`;
    if (parsed?.type === "all") return "all reachable contacts";
  } catch {
    return null;
  }
  return null;
}

export default async function BroadcastsPage({ searchParams }: PageProps) {
  const params = await searchParams;
  const page = pageFrom(params.page);
  const campaignId = Number(first(params.campaign));
  const selectedId = Number.isInteger(campaignId) && campaignId > 0 ? campaignId : null;

  const { business, reachable, error } = await getPrimaryBusiness();

  if (!business) {
    return (
      <>
        <PageHeader title="Broadcasts" description="Send one approved template to many customers." />
        <Alert variant={reachable ? "warning" : "error"} title={reachable ? "No business found" : "API unreachable"}>
          {reachable
            ? "Create a business through the admin API to send campaigns."
            : error ?? "Could not reach the API server."}
        </Alert>
      </>
    );
  }

  const tz = businessTimezone(business);

  const [audienceResult, listResult, tagsResult, segmentsResult, templatesResult] = await Promise.all([
    apiGet<{ total: number }>(`/admin/businesses/${business.id}/broadcasts/audience`),
    apiGet<Broadcast[]>(
      `/admin/businesses/${business.id}/broadcasts${qs({
        limit: PAGE_SIZE + 1,
        offset: pageOffset(page),
      })}`,
    ),
    getTags(business.id),
    apiGet<SegmentSummary[]>(`/admin/businesses/${business.id}/segments`),
    apiGet<MessageTemplate[]>(`/admin/businesses/${business.id}/templates`),
  ]);

  const audienceTotal = audienceResult.ok ? Number(audienceResult.data?.total) || 0 : 0;
  const availableTags = tagsResult.ok ? tagsResult.items : [];
  const segments = segmentsResult.ok && Array.isArray(segmentsResult.data) ? segmentsResult.data : [];
  const templates = templatesResult.ok && Array.isArray(templatesResult.data) ? templatesResult.data : [];
  const rows = listResult.ok && Array.isArray(listResult.data) ? listResult.data : [];
  const hasMore = rows.length > PAGE_SIZE;
  const broadcasts = hasMore ? rows.slice(0, PAGE_SIZE) : rows;
  const unsupported = !listResult.ok && listResult.notFound;

  let selected: Broadcast | null = null;
  let recipients: BroadcastRecipient[] = [];
  if (selectedId && listResult.ok) {
    const [one, people] = await Promise.all([
      apiGet<Broadcast>(`/admin/businesses/${business.id}/broadcasts/${selectedId}`),
      apiGet<BroadcastRecipient[]>(
        `/admin/businesses/${business.id}/broadcasts/${selectedId}/recipients${qs({ limit: 200 })}`,
      ),
    ]);
    if (one.ok) selected = one.data;
    if (people.ok && Array.isArray(people.data)) recipients = people.data;
  }

  return (
    <>
      <PageHeader
        title="Broadcasts"
        description="Send one Meta-approved template to opted-in customers. Every send is queued durably."
      />

      {!listResult.ok && !unsupported ? (
        <Alert variant="error" title="Could not load campaigns" className="mb-5">
          {listResult.error}
        </Alert>
      ) : null}

      {unsupported ? (
        <Alert variant="warning" title="Broadcasts need the latest API" className="mb-5">
          The booking bot server does not expose the broadcast endpoints yet. Deploy the current
          version of <span className="font-mono">wa-bot</span>.
        </Alert>
      ) : null}

      <Card className="mb-6">
        <CardHeader>
          <CardTitle>New campaign</CardTitle>
          <CardDescription>
            Templates must be approved in Meta WhatsApp Manager. Marketing templates are not
            delivered to users who opted out.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <BroadcastForm
            businessId={business.id}
            audienceTotal={audienceTotal}
            tags={availableTags}
            segments={segments}
            templates={templates}
          />
        </CardContent>
      </Card>

      <section aria-labelledby="campaigns-heading">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 id="campaigns-heading" className="text-base font-semibold">
            Campaigns
          </h2>
          <div className="flex items-center gap-2">
            {audienceResult.ok ? (
              <span className="text-xs text-muted-foreground">
                {audienceTotal} reachable contact{audienceTotal === 1 ? "" : "s"}
              </span>
            ) : null}
            <Link
              href={paginationHref("/broadcasts", params, page)}
              className={buttonVariants({ variant: "outline", size: "sm" })}
            >
              Refresh
            </Link>
          </div>
        </div>

        {broadcasts.length === 0 ? (
          <EmptyState
            title={listResult.ok ? "No campaigns yet" : "Campaigns unavailable"}
            description={
              listResult.ok
                ? "Queue a template above to reach your opted-in customers."
                : listResult.error
            }
          />
        ) : (
          <>
            <div className="overflow-x-auto rounded-lg border bg-card">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Campaign</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Progress</TableHead>
                    <TableHead>Created</TableHead>
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {broadcasts.map((broadcast) => {
                    const done = broadcast.sent + broadcast.failed + broadcast.skipped;
                    const pct = broadcast.total
                      ? Math.round((done / broadcast.total) * 100)
                      : 0;
                    const scheduledFor =
                      broadcast.status === "queued" &&
                      typeof broadcast.scheduled_at === "number" &&
                      broadcast.scheduled_at > Date.now()
                        ? broadcast.scheduled_at
                        : null;
                    return (
                      <TableRow key={broadcast.id}>
                        <TableCell>
                          <Link
                            href={`/broadcasts?campaign=${broadcast.id}`}
                            className="font-medium underline-offset-4 hover:underline"
                          >
                            {firstName(broadcast)}
                          </Link>
                          <span className="block text-xs text-muted-foreground">
                            #{broadcast.id} · template {broadcast.template_name}
                            {describeAudience(broadcast)
                              ? ` · ${describeAudience(broadcast)}`
                              : ""}
                          </span>
                        </TableCell>
                        <TableCell>
                          <Badge
                            variant={scheduledFor ? "outline" : statusVariant(broadcast.status)}
                          >
                            {scheduledFor ? "scheduled" : broadcast.status}
                          </Badge>
                          {scheduledFor ? (
                            <span className="mt-1 block text-xs text-muted-foreground">
                              {formatDateTime(scheduledFor, tz)}
                            </span>
                          ) : null}
                        </TableCell>
                        <TableCell className="min-w-40">
                          <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
                            <div
                              className="h-full rounded-full bg-emerald-500"
                              style={{ width: `${Math.min(100, Math.max(0, pct))}%` }}
                            />
                          </div>
                          <p className="mt-1 text-xs text-muted-foreground">
                            {broadcast.sent} sent · {broadcast.queued} queued · {broadcast.failed}{" "}
                            failed · {broadcast.skipped} skipped of {broadcast.total}
                          </p>
                        </TableCell>
                        <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
                          {formatDateTime(broadcast.created_at, tz)}
                        </TableCell>
                        <TableCell className="text-right">
                          {broadcast.status === "queued" ? (
                            <CancelBroadcastButton
                              businessId={business.id}
                              broadcastId={broadcast.id}
                              name={firstName(broadcast)}
                              total={broadcast.total}
                            />
                          ) : (
                            <span className="text-xs text-muted-foreground">—</span>
                          )}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>

            <Pagination
              page={page}
              hasMore={hasMore}
              pathname="/broadcasts"
              params={params}
            />
          </>
        )}
      </section>

      {selected ? (
        <section aria-labelledby="recipients-heading" className="mt-8">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 id="recipients-heading" className="text-base font-semibold">
              Recipients of {firstName(selected)}
            </h2>
            <Link
              href={`/broadcasts${page > 1 ? `?page=${page}` : ""}`}
              className={buttonVariants({ variant: "ghost", size: "sm" })}
            >
              Close
            </Link>
          </div>
          <div className="mb-3 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <Badge variant={statusVariant(selected.status)} className="capitalize">
              {selected.status}
            </Badge>
            <span>
              {selected.sent} sent · {selected.queued} queued · {selected.failed} failed ·{" "}
              {selected.skipped} skipped of {selected.total}
            </span>
          </div>

          {recipients.length === 0 ? (
            <EmptyState title="No recipients" description="This campaign has no recipient rows." />
          ) : (
            <div className="max-h-[28rem] overflow-auto rounded-lg border bg-card">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Phone</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Error</TableHead>
                    <TableHead>Queued</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {recipients.map((recipient) => (
                    <TableRow key={recipient.id}>
                      <TableCell className="whitespace-nowrap font-medium">
                        {recipient.phone}
                      </TableCell>
                      <TableCell>
                        <Badge variant={statusVariant(recipient.status)} className="capitalize">
                          {recipient.status}
                        </Badge>
                      </TableCell>
                      <TableCell>
                        {recipient.error ? (
                          <span
                            className="block max-w-[20rem] truncate text-xs text-red-600 dark:text-red-400"
                            title={recipient.error}
                          >
                            {recipient.error}
                          </span>
                        ) : (
                          <span className="text-xs text-muted-foreground">—</span>
                        )}
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
                        {formatDateTime(recipient.created_at, tz)}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </section>
      ) : null}
    </>
  );
}
