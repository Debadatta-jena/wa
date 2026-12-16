import type { Metadata } from "next";
import Link from "next/link";

import { HolidayManager } from "@/components/holiday-manager";
import { HoursEditor } from "@/components/hours-editor";
import { PageHeader } from "@/components/page-header";
import { ResourceManager } from "@/components/resource-manager";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  businessTimezone,
  getHolidays,
  getHours,
  getPrimaryBusiness,
  getResources,
  getWaitlist,
} from "@/lib/data";
import { formatDateTime } from "@/lib/format";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Schedule",
};

interface PageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

function first(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) return value[0];
  return value;
}

export default async function SchedulePage({ searchParams }: PageProps) {
  const params = await searchParams;
  const scopeRaw = first(params.scope);
  const { business, reachable, error } = await getPrimaryBusiness();

  if (!business) {
    return (
      <>
        <PageHeader title="Schedule" description="Staff, opening hours, holidays and waitlist." />
        <Alert variant={reachable ? "warning" : "error"} title={reachable ? "No business found" : "API unreachable"}>
          {reachable
            ? "Create a business through the admin API before configuring a schedule."
            : error ?? "Could not reach the API server."}
        </Alert>
      </>
    );
  }

  const tz = businessTimezone(business);
  const [resourcesRes, hoursRes, holidaysRes, waitlistRes] = await Promise.all([
    getResources(business.id),
    getHours(business.id),
    getHolidays(business.id),
    getWaitlist(business.id),
  ]);

  const resources = resourcesRes.items;
  const scopeResource = scopeRaw
    ? resources.find((resource) => String(resource.id) === scopeRaw)
    : undefined;
  const businessHours = hoursRes.items.filter((row) => row.resource_id == null);
  const scopeHours = scopeResource
    ? hoursRes.items.filter((row) => row.resource_id === scopeResource.id)
    : businessHours;
  const inheriting = Boolean(scopeResource && scopeHours.length === 0);
  const editorHours = inheriting ? businessHours : scopeHours;

  const failed = [resourcesRes, hoursRes, holidaysRes, waitlistRes].filter((load) => !load.ok);

  return (
    <>
      <PageHeader
        title="Schedule"
        description={`Staff, hours, closures and the waitlist${tz ? ` · times in ${tz}` : ""}.`}
      />

      {failed.length ? (
        <Alert variant="warning" title="Some scheduling data could not be loaded" className="mb-5">
          {failed.map((load) => load.error).filter(Boolean).join(" · ")}
        </Alert>
      ) : null}

      <div className="space-y-5">
        <ResourceManager businessId={business.id} resources={resources} />

        <section className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <Link
              href="/schedule"
              aria-current={scopeResource ? undefined : "page"}
              className={buttonVariants({
                variant: scopeResource ? "outline" : "default",
                size: "sm",
              })}
            >
              Business hours
            </Link>
            {resources.map((resource) => {
              const active = scopeResource?.id === resource.id;
              return (
                <Link
                  key={resource.id}
                  href={`/schedule?scope=${resource.id}`}
                  aria-current={active ? "page" : undefined}
                  className={buttonVariants({ variant: active ? "default" : "outline", size: "sm" })}
                >
                  {resource.name}
                </Link>
              );
            })}
          </div>

          <HoursEditor
            key={`hours-${scopeResource?.id ?? "business"}`}
            businessId={business.id}
            hours={editorHours}
            resourceId={scopeResource?.id ?? null}
            scopeName={scopeResource?.name ?? "Business-wide"}
            inheriting={inheriting}
            hasCustomHours={Boolean(scopeResource && scopeHours.length > 0)}
          />
        </section>

        <HolidayManager
          businessId={business.id}
          holidays={holidaysRes.items}
          resources={resources}
        />

        <Card>
          <CardHeader className="border-b py-3">
            <CardTitle className="text-sm">
              Waitlist · {waitlistRes.items.filter((row) => row.status === "waiting").length} waiting
            </CardTitle>
          </CardHeader>
          <CardContent className="p-0">
            {waitlistRes.items.length === 0 ? (
              <EmptyState
                className="m-4 border-0 bg-transparent"
                title="The waitlist is empty"
                description="When a requested time has no openings, the bot adds the customer here."
              />
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Customer</TableHead>
                    <TableHead>Service</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Requested</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {waitlistRes.items.map((entry) => (
                    <TableRow key={entry.id}>
                      <TableCell className="font-medium">{entry.customer}</TableCell>
                      <TableCell>{entry.service ?? "—"}</TableCell>
                      <TableCell>
                        <Badge variant={entry.status === "waiting" ? "warning" : "secondary"}>
                          {entry.status}
                        </Badge>
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
                        {entry.created_at ? formatDateTime(entry.created_at, tz) : "—"}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      </div>
    </>
  );
}
