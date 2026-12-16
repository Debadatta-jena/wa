"use client";

import * as React from "react";
import { useActionState } from "react";

import type { ActionState } from "@/actions/bookings";
import { createResourceAction, setResourceActiveAction } from "@/actions/schedule";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { Resource } from "@/lib/types";

const initialState: ActionState = {};

function isActive(resource: Resource): boolean {
  return resource.active === true || resource.active === 1;
}

function ResourceToggle({ businessId, resource }: { businessId: number; resource: Resource }) {
  const [state, formAction, pending] = useActionState(setResourceActiveAction, initialState);
  const active = isActive(resource);

  return (
    <div className="flex flex-col items-end gap-1">
      <form action={formAction}>
        <input type="hidden" name="businessId" value={businessId} />
        <input type="hidden" name="id" value={resource.id} />
        <input type="hidden" name="active" value={active ? "false" : "true"} />
        <Button type="submit" variant="outline" size="sm" disabled={pending}>
          {pending ? "Saving…" : active ? "Pause" : "Activate"}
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

interface ResourceManagerProps {
  businessId: number;
  resources: Resource[];
}

export function ResourceManager({ businessId, resources }: ResourceManagerProps) {
  const [state, formAction, pending] = useActionState(createResourceAction, initialState);

  return (
    <section className="space-y-4 rounded-lg border bg-card p-5">
      <div>
        <h2 className="text-base font-semibold">Staff &amp; resources</h2>
        <p className="text-sm text-muted-foreground">
          Each active resource can take one booking at a time. Paused resources stay on past
          bookings but receive no new ones.
        </p>
      </div>

      <form action={formAction} className="flex flex-col gap-3 sm:flex-row sm:items-end">
        <input type="hidden" name="businessId" value={businessId} />
        <div className="flex-1 space-y-2">
          <Label htmlFor="resource-name">New resource name</Label>
          <Input id="resource-name" name="name" maxLength={80} placeholder="e.g. Priya" required />
        </div>
        <Button type="submit" disabled={pending}>
          {pending ? "Adding…" : "Add resource"}
        </Button>
      </form>

      {state.error ? <Alert variant="error">{state.error}</Alert> : null}
      {state.ok ? <Alert variant="success">{state.message}</Alert> : null}

      {resources.length === 0 ? (
        <p className="rounded-md border border-dashed bg-muted/20 p-4 text-sm text-muted-foreground">
          No resources yet. The bot will use a single calendar until you add staff.
        </p>
      ) : (
        <ul className="divide-y rounded-md border">
          {resources.map((resource) => (
            <li key={resource.id} className="flex items-center justify-between gap-3 p-3">
              <div className="min-w-0">
                <p className="truncate text-sm font-medium">{resource.name}</p>
                <p className="text-xs text-muted-foreground">Resource #{resource.id}</p>
              </div>
              <div className="flex items-center gap-3">
                <Badge variant={isActive(resource) ? "success" : "secondary"}>
                  {isActive(resource) ? "active" : "paused"}
                </Badge>
                <ResourceToggle businessId={businessId} resource={resource} />
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
