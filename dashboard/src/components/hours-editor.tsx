"use client";

import * as React from "react";
import { useActionState } from "react";

import type { ActionState } from "@/actions/bookings";
import { inheritBusinessHoursAction, saveBusinessHoursAction } from "@/actions/schedule";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { WEEKDAY_LABELS } from "@/lib/format";
import type { HourWindow } from "@/lib/types";

const initialState: ActionState = {};

interface WindowInput {
  opens: string;
  closes: string;
}

type DayWindows = WindowInput[][];

function toTime(minutes: number): string {
  const total = Math.max(0, Math.min(1439, Math.round(Number(minutes) || 0)));
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

function initialWindows(hours: HourWindow[]): DayWindows {
  const days: DayWindows = Array.from({ length: 7 }, () => []);
  for (const row of hours) {
    const day = Number(row.weekday);
    if (!Number.isInteger(day) || day < 0 || day > 6) continue;
    days[day].push({ opens: toTime(row.opens), closes: toTime(row.closes) });
  }
  return days.map((windows) =>
    [...windows].sort((a, b) => a.opens.localeCompare(b.opens) || a.closes.localeCompare(b.closes)),
  );
}

interface HoursEditorProps {
  businessId: number;
  /** Windows for the selected scope (resource-specific, or business-wide). */
  hours: HourWindow[];
  /** null = business-wide schedule. */
  resourceId: number | null;
  scopeName: string;
  /** True when a resource has no custom rows and follows the business hours. */
  inheriting: boolean;
  hasCustomHours: boolean;
}

export function HoursEditor({
  businessId,
  hours,
  resourceId,
  scopeName,
  inheriting,
  hasCustomHours,
}: HoursEditorProps) {
  const [state, formAction, pending] = useActionState(saveBusinessHoursAction, initialState);
  const [inheritState, inheritAction, inheritPending] = useActionState(
    inheritBusinessHoursAction,
    initialState,
  );
  const [days, setDays] = React.useState<DayWindows>(() => initialWindows(hours));

  function updateWindow(day: number, index: number, patch: Partial<WindowInput>) {
    setDays((current) =>
      current.map((windows, d) =>
        d === day ? windows.map((window, i) => (i === index ? { ...window, ...patch } : window)) : windows,
      ),
    );
  }

  function toggleDay(day: number, open: boolean) {
    setDays((current) =>
      current.map((windows, d) =>
        d === day ? (open ? [{ opens: "09:00", closes: "17:00" }] : []) : windows,
      ),
    );
  }

  function addWindow(day: number) {
    setDays((current) =>
      current.map((windows, d) => {
        if (d !== day) return windows;
        const last = windows[windows.length - 1];
        return [...windows, { opens: last?.closes ?? "09:00", closes: "17:00" }];
      }),
    );
  }

  function removeWindow(day: number, index: number) {
    setDays((current) =>
      current.map((windows, d) =>
        d === day ? windows.filter((_, i) => i !== index) : windows,
      ),
    );
  }

  const openDays = days.filter((windows) => windows.length > 0).length;

  return (
    <section className="space-y-4 rounded-lg border bg-card p-5">
      <div>
        <h2 className="text-base font-semibold">
          Opening hours · <span className="font-normal">{scopeName}</span>
        </h2>
        <p className="text-sm text-muted-foreground">
          {resourceId === null
            ? "Business-wide windows apply to every resource without a custom schedule. Add a second window for a lunch break."
            : `These windows override the business hours for ${scopeName} only.`}{" "}
          Times use the business timezone.
        </p>
        {inheriting ? (
          <p className="mt-2 rounded-md border border-dashed bg-muted/20 px-3 py-2 text-xs text-muted-foreground">
            {scopeName} currently inherits the business hours. The form below is pre-filled with
            them; saving creates a custom schedule for this resource.
          </p>
        ) : null}
      </div>

      <form action={formAction} className="space-y-2">
        <input type="hidden" name="businessId" value={businessId} />
        {resourceId !== null ? <input type="hidden" name="resourceId" value={resourceId} /> : null}
        {days.flatMap((windows, day) =>
          windows.map((window, index) => (
            <React.Fragment key={`hidden-${day}-${index}`}>
              <input type="hidden" name="weekday" value={day} />
              <input type="hidden" name="opens" value={window.opens} />
              <input type="hidden" name="closes" value={window.closes} />
            </React.Fragment>
          )),
        )}

        <div className="divide-y rounded-md border">
          {WEEKDAY_LABELS.map((label, day) => {
            const windows = days[day] ?? [];
            return (
              <div
                key={label}
                className="grid gap-3 p-3 md:grid-cols-[10rem_minmax(0,1fr)] md:items-start"
              >
                <label className="flex items-center gap-2 text-sm font-medium">
                  <input
                    type="checkbox"
                    checked={windows.length > 0}
                    onChange={(event) => toggleDay(day, event.target.checked)}
                    className="h-4 w-4 rounded border-input accent-foreground"
                  />
                  {label}
                </label>

                <div className="space-y-2">
                  {windows.length === 0 ? (
                    <p className="text-xs text-muted-foreground">Closed</p>
                  ) : (
                    windows.map((window, index) => (
                      <div key={index} className="flex flex-wrap items-center gap-2">
                        <Input
                          type="time"
                          value={window.opens}
                          onChange={(event) =>
                            updateWindow(day, index, { opens: event.target.value })
                          }
                          aria-label={`${label} opening time ${index + 1}`}
                          className="w-[8.5rem]"
                        />
                        <span className="text-xs text-muted-foreground">to</span>
                        <Input
                          type="time"
                          value={window.closes}
                          onChange={(event) =>
                            updateWindow(day, index, { closes: event.target.value })
                          }
                          aria-label={`${label} closing time ${index + 1}`}
                          className="w-[8.5rem]"
                        />
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => removeWindow(day, index)}
                          className="text-red-700 hover:text-red-800 dark:text-red-400"
                        >
                          Remove
                        </Button>
                      </div>
                    ))
                  )}

                  {windows.length > 0 ? (
                    <Button type="button" variant="ghost" size="sm" onClick={() => addWindow(day)}>
                      Add window
                    </Button>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <p className="text-xs text-muted-foreground">
            {openDays === 0
              ? "No open days selected."
              : `${openDays} open day${openDays === 1 ? "" : "s"}.`}
          </p>
          <Button type="submit" disabled={pending}>
            {pending ? "Saving…" : "Save hours"}
          </Button>
        </div>
      </form>

      {resourceId !== null && hasCustomHours ? (
        <form action={inheritAction} className="flex flex-wrap items-center justify-between gap-2 border-t pt-3">
          <input type="hidden" name="businessId" value={businessId} />
          <input type="hidden" name="resourceId" value={resourceId} />
          <p className="text-xs text-muted-foreground">
            Stop overriding the business schedule for {scopeName}.
          </p>
          <Button type="submit" variant="outline" size="sm" disabled={inheritPending}>
            {inheritPending ? "Removing…" : "Inherit business hours"}
          </Button>
        </form>
      ) : null}

      {state.error ? <Alert variant="error">{state.error}</Alert> : null}
      {state.ok ? <Alert variant="success">{state.message}</Alert> : null}
      {inheritState.error ? <Alert variant="error">{inheritState.error}</Alert> : null}
      {inheritState.ok ? <Alert variant="success">{inheritState.message}</Alert> : null}
    </section>
  );
}
