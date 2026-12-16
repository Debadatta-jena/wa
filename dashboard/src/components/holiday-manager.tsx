"use client";

import * as React from "react";
import { useActionState } from "react";

import type { ActionState } from "@/actions/bookings";
import { addHolidayAction, deleteHolidayAction } from "@/actions/schedule";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { Holiday, Resource } from "@/lib/types";

const initialState: ActionState = {};

function resourceName(holiday: Holiday, resources: Resource[]): string {
  if (holiday.resource_id == null) return "Whole business";
  return resources.find((resource) => resource.id === holiday.resource_id)?.name ?? `Resource #${holiday.resource_id}`;
}

function formatDate(iso: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) return iso;
  return new Intl.DateTimeFormat("en-US", {
    dateStyle: "medium",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))));
}

function DeleteHoliday({ businessId, holiday }: { businessId: number; holiday: Holiday }) {
  const [state, formAction, pending] = useActionState(deleteHolidayAction, initialState);

  return (
    <div className="flex flex-col items-end gap-1">
      <form action={formAction}>
        <input type="hidden" name="businessId" value={businessId} />
        <input type="hidden" name="id" value={holiday.id} />
        <Button type="submit" variant="ghost" size="sm" disabled={pending}>
          {pending ? "Removing…" : "Remove"}
        </Button>
      </form>
      {state.error ? (
        <p className="max-w-[14rem] text-right text-[11px] leading-snug text-red-600 dark:text-red-400">
          {state.error}
        </p>
      ) : null}
    </div>
  );
}

interface HolidayManagerProps {
  businessId: number;
  holidays: Holiday[];
  resources: Resource[];
}

export function HolidayManager({ businessId, holidays, resources }: HolidayManagerProps) {
  const [state, formAction, pending] = useActionState(addHolidayAction, initialState);

  return (
    <section className="space-y-4 rounded-lg border bg-card p-5">
      <div>
        <h2 className="text-base font-semibold">Holidays &amp; closures</h2>
        <p className="text-sm text-muted-foreground">
          A closure blocks booking for the whole business, or only for one resource.
        </p>
      </div>

      <form action={formAction} className="grid gap-3 sm:grid-cols-[10rem_minmax(0,1fr)_minmax(0,12rem)_auto] sm:items-end">
        <input type="hidden" name="businessId" value={businessId} />
        <div className="space-y-2">
          <Label htmlFor="holiday-date">Date</Label>
          <Input id="holiday-date" name="date" type="date" required />
        </div>
        <div className="space-y-2">
          <Label htmlFor="holiday-reason">Reason (optional)</Label>
          <Input id="holiday-reason" name="reason" maxLength={120} placeholder="Public holiday" />
        </div>
        <div className="space-y-2">
          <Label htmlFor="holiday-resource">Applies to</Label>
          <select
            id="holiday-resource"
            name="resource_id"
            defaultValue=""
            className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
          >
            <option value="">Whole business</option>
            {resources.map((resource) => (
              <option key={resource.id} value={resource.id}>
                {resource.name}
              </option>
            ))}
          </select>
        </div>
        <Button type="submit" disabled={pending}>
          {pending ? "Adding…" : "Add holiday"}
        </Button>
      </form>

      {state.error ? <Alert variant="error">{state.error}</Alert> : null}
      {state.ok ? <Alert variant="success">{state.message}</Alert> : null}

      {holidays.length === 0 ? (
        <p className="rounded-md border border-dashed bg-muted/20 p-4 text-sm text-muted-foreground">
          No holidays scheduled. Booking availability follows the opening hours.
        </p>
      ) : (
        <ul className="divide-y rounded-md border">
          {holidays.map((holiday) => (
            <li key={holiday.id} className="flex items-center justify-between gap-3 p-3">
              <div className="min-w-0">
                <p className="text-sm font-medium">{formatDate(holiday.date)}</p>
                <p className="truncate text-xs text-muted-foreground">
                  {holiday.reason ? `${holiday.reason} · ` : ""}
                  {resourceName(holiday, resources)}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <Badge variant={holiday.resource_id == null ? "secondary" : "outline"}>
                  {holiday.resource_id == null ? "business" : "resource"}
                </Badge>
                <DeleteHoliday businessId={businessId} holiday={holiday} />
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
