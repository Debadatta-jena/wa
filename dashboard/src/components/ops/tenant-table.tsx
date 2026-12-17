"use client";

import Link from "next/link";
import * as React from "react";

import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatMoney, relativeTime } from "@/lib/format";
import type { PlatformBusiness } from "@/lib/types";

const PLAN_TONE: Record<string, "default" | "success" | "warning" | "outline"> = {
  free: "outline",
  trial: "warning",
  starter: "default",
  pro: "success",
};

export function TenantTable({ businesses }: { businesses: PlatformBusiness[] }) {
  const [query, setQuery] = React.useState("");
  const filtered = businesses.filter((business) => {
    const haystack = `${business.name} ${business.slug ?? ""} #${business.id} ${business.plan ?? ""}`.toLowerCase();
    return haystack.includes(query.trim().toLowerCase());
  });

  return (
    <div className="space-y-3">
      <Input
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder="Filter by name, slug, id or plan…"
        aria-label="Filter tenants"
        className="max-w-sm"
      />
      <div className="rounded-lg border bg-card">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Business</TableHead>
              <TableHead>Plan</TableHead>
              <TableHead>Members</TableHead>
              <TableHead>Messages in</TableHead>
              <TableHead>Messages out</TableHead>
              <TableHead>Bookings</TableHead>
              <TableHead>Revenue</TableHead>
              <TableHead>Contacts</TableHead>
              <TableHead>Outbox</TableHead>
              <TableHead>Last message</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {filtered.map((business) => (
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
                  <Badge variant={PLAN_TONE[String(business.plan ?? "free")] ?? "outline"} className="capitalize">
                    {business.plan ?? "free"}
                  </Badge>
                  {business.subscription_status ? (
                    <p className="mt-1 text-[11px] capitalize text-muted-foreground">
                      {business.subscription_status}
                    </p>
                  ) : null}
                </TableCell>
                <TableCell className="tabular-nums">{business.members}</TableCell>
                <TableCell className="tabular-nums">{business.messages_in}</TableCell>
                <TableCell className="tabular-nums">{business.messages_out}</TableCell>
                <TableCell className="tabular-nums">{business.bookings}</TableCell>
                <TableCell className="tabular-nums">
                  {formatMoney(business.revenue_cents, business.currency ?? "USD")}
                </TableCell>
                <TableCell className="tabular-nums">{business.contacts}</TableCell>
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
            {!filtered.length ? (
              <TableRow>
                <TableCell colSpan={10} className="py-8 text-center text-sm text-muted-foreground">
                  No tenants match “{query}”.
                </TableCell>
              </TableRow>
            ) : null}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
