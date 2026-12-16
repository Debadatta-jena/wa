import type { Metadata } from "next";
import Link from "next/link";

import { CancelBookingButton } from "@/components/cancel-booking-button";
import { PageHeader } from "@/components/page-header";
import { Pagination } from "@/components/pagination";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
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
import { businessTimezone, getBookingCounts, getPrimaryBusiness } from "@/lib/data";
import { formatDateTime, formatMoney } from "@/lib/format";
import { PAGE_SIZE, pageFrom, pageOffset } from "@/lib/pagination";
import type { Booking } from "@/lib/types";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Bookings",
};

interface PageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

function first(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) return value[0];
  return value;
}

function reminderLabel(booking: Booking, tz?: string | null): string {
  if (booking.reminded_at) return `Sent · ${formatDateTime(booking.reminded_at, tz)}`;
  if (booking.reminder_queued_at) return "Queued";
  if (booking.remind_attempts && booking.remind_attempts > 0) {
    return `Retried ${booking.remind_attempts}×`;
  }
  if (booking.reminded === 1) return "Sent";
  return "—";
}

function buildHref(status: string, upcoming: boolean): string {
  const params = new URLSearchParams();
  if (status !== "all") params.set("status", status);
  if (upcoming) params.set("upcoming", "1");
  const query = params.toString();
  return query ? `/bookings?${query}` : "/bookings";
}

export default async function BookingsPage({ searchParams }: PageProps) {
  const params = await searchParams;
  const rawStatus = first(params.status) ?? "all";
  const status = rawStatus === "confirmed" || rawStatus === "cancelled" ? rawStatus : "all";
  const upcoming = first(params.upcoming) === "1";
  const page = pageFrom(params.page);

  const { business, reachable, error } = await getPrimaryBusiness();

  if (!business) {
    return (
      <>
        <PageHeader title="Bookings" description="Appointments booked through the bot." />
        <Alert variant={reachable ? "warning" : "error"} title={reachable ? "No business found" : "API unreachable"}>
          {reachable ? "Create a business through the admin API to see bookings." : error ?? "Could not reach the API server."}
        </Alert>
      </>
    );
  }

  const tz = businessTimezone(business);
  const query = new URLSearchParams({
    limit: String(PAGE_SIZE + 1),
    offset: String(pageOffset(page)),
  });
  if (status !== "all") query.set("status", status);
  if (upcoming) query.set("upcoming", "1");

  const [result, countsRes] = await Promise.all([
    apiGet<Booking[]>(`/admin/businesses/${business.id}/bookings?${query.toString()}`),
    getBookingCounts(business.id),
  ]);

  const rows = result.ok ? result.data : [];
  const hasMore = rows.length > PAGE_SIZE;
  const bookings = hasMore ? rows.slice(0, PAGE_SIZE) : rows;
  const counts = countsRes.ok ? countsRes.counts : null;
  const currency = business.currency || "USD";
  const exportParams = new URLSearchParams();
  if (status !== "all") exportParams.set("status", status);
  if (upcoming) exportParams.set("upcoming", "1");
  const exportQuery = exportParams.toString();

  return (
    <>
      <PageHeader
        title="Bookings"
        description={
          counts
            ? `${counts.all} booking${counts.all === 1 ? "" : "s"}${tz ? ` · times in ${tz}` : ""}.`
            : `${tz ? `Times in ${tz}.` : "Appointments booked through the bot."}`
        }
        actions={
          <>
            <a
              href={`/bookings/export${exportQuery ? `?${exportQuery}` : ""}`}
              className={buttonVariants({ variant: "outline", size: "sm" })}
            >
              Export CSV
            </a>
            <Link
              href={buildHref(status, !upcoming)}
              className={buttonVariants({ variant: upcoming ? "default" : "outline", size: "sm" })}
            >
              {upcoming ? "Showing upcoming" : "Upcoming only"}
            </Link>
            <Link href={buildHref(status, upcoming)} className={buttonVariants({ variant: "outline", size: "sm" })}>
              Refresh
            </Link>
          </>
        }
      />

      {!result.ok ? (
        <Alert variant="error" title="Could not load bookings" className="mb-5">
          {result.error}
        </Alert>
      ) : null}
      {!countsRes.ok ? (
        <Alert variant="warning" title="Booking totals unavailable" className="mb-5">
          {countsRes.error}
        </Alert>
      ) : null}

      <div className="mb-4 flex flex-wrap items-center gap-2">
        {(
          [
            { key: "all", label: "All", count: counts?.all },
            { key: "confirmed", label: "Confirmed", count: counts?.confirmed },
            { key: "cancelled", label: "Cancelled", count: counts?.cancelled },
          ] as const
        ).map((tab) => (
          <Link
            key={tab.key}
            href={buildHref(tab.key, upcoming)}
            aria-current={status === tab.key ? "page" : undefined}
            className={buttonVariants({
              variant: status === tab.key ? "default" : "outline",
              size: "sm",
            })}
          >
            {tab.label}
            {tab.count !== undefined ? <span className="text-[11px] opacity-70">{tab.count}</span> : null}
          </Link>
        ))}
        {upcoming ? (
          <Badge variant="outline" className="ml-1">
            {counts ? `${counts.upcoming} upcoming` : "upcoming only"}
          </Badge>
        ) : null}
      </div>

      {bookings.length === 0 ? (
        <EmptyState
          title={counts && counts.all === 0 ? "No bookings yet" : "No bookings match this filter"}
          description={
            counts && counts.all === 0
              ? "Bookings created by the bot will show up here."
              : "Try a different status or turn off the upcoming filter."
          }
        />
      ) : (
        <>
          <Card className="hidden md:block">
            <CardContent className="p-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Customer</TableHead>
                    <TableHead>Service</TableHead>
                    <TableHead>When</TableHead>
                    <TableHead className="text-right">Price</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Reminder</TableHead>
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {bookings.map((booking) => (
                    <TableRow key={booking.id}>
                      <TableCell>
                        <span className="font-medium">{booking.customer}</span>
                        {booking.source === "chat" || booking.reference ? (
                          <span className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                            {booking.source === "chat" ? (
                              <Badge variant="outline" className="px-1.5 py-0 text-[10px]">
                                web chat
                              </Badge>
                            ) : null}
                            {booking.reference ? <span>{booking.reference}</span> : null}
                          </span>
                        ) : null}
                      </TableCell>
                      <TableCell>
                        {booking.service}
                        <span className="ml-1 text-xs text-muted-foreground">
                          ({Math.max(1, Math.round((booking.end_ts - booking.start_ts) / 60000))} min)
                        </span>
                      </TableCell>
                      <TableCell className="whitespace-nowrap">{formatDateTime(booking.start_ts, tz)}</TableCell>
                      <TableCell className="text-right tabular-nums">
                        {typeof booking.price_cents === "number"
                          ? formatMoney(booking.price_cents, currency)
                          : "—"}
                      </TableCell>
                      <TableCell>
                        <Badge variant={booking.status === "confirmed" ? "success" : "secondary"}>
                          {booking.status}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground">{reminderLabel(booking, tz)}</TableCell>
                      <TableCell className="text-right">
                        {booking.status === "confirmed" ? (
                          <CancelBookingButton
                            bookingId={booking.id}
                            customer={booking.customer}
                            service={booking.service}
                            when={formatDateTime(booking.start_ts, tz)}
                          />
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
            {bookings.map((booking) => (
              <Card key={booking.id}>
                <CardContent className="space-y-3 p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="truncate font-medium">{booking.customer}</p>
                      <p className="text-sm text-muted-foreground">{booking.service}</p>
                      {booking.source === "chat" || booking.reference ? (
                        <span className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                          {booking.source === "chat" ? (
                            <Badge variant="outline" className="px-1.5 py-0 text-[10px]">
                              web chat
                            </Badge>
                          ) : null}
                          {booking.reference ? <span>{booking.reference}</span> : null}
                        </span>
                      ) : null}
                    </div>
                    <Badge variant={booking.status === "confirmed" ? "success" : "secondary"}>
                      {booking.status}
                    </Badge>
                  </div>
                  <div className="grid grid-cols-2 gap-2 text-xs">
                    <div>
                      <p className="text-muted-foreground">When</p>
                      <p>{formatDateTime(booking.start_ts, tz)}</p>
                    </div>
                    <div>
                      <p className="text-muted-foreground">Reminder</p>
                      <p>{reminderLabel(booking, tz)}</p>
                    </div>
                    <div>
                      <p className="text-muted-foreground">Price</p>
                      <p>
                        {typeof booking.price_cents === "number"
                          ? formatMoney(booking.price_cents, currency)
                          : "—"}
                      </p>
                    </div>
                  </div>
                  {booking.status === "confirmed" ? (
                    <div className="flex justify-end">
                      <CancelBookingButton
                        bookingId={booking.id}
                        customer={booking.customer}
                        service={booking.service}
                        when={formatDateTime(booking.start_ts, tz)}
                      />
                    </div>
                  ) : null}
                </CardContent>
              </Card>
            ))}
          </div>

          <Pagination
            page={page}
            hasMore={hasMore}
            pathname="/bookings"
            params={params}
            total={
              upcoming
                ? counts?.upcoming
                : status === "confirmed"
                  ? counts?.confirmed
                  : status === "cancelled"
                    ? counts?.cancelled
                    : counts?.all
            }
          />
        </>
      )}
    </>
  );
}
