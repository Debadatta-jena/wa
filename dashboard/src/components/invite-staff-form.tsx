"use client";

import * as React from "react";
import { useActionState } from "react";

import { inviteStaffAction, type StaffState } from "@/actions/staff";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

const initialState: StaffState = {};

export function InviteStaffForm({ businessId }: { businessId: number }) {
  const [state, formAction, pending] = useActionState(inviteStaffAction, initialState);

  return (
    <form action={formAction} className="space-y-3">
      {state.error ? <Alert variant="error">{state.error}</Alert> : null}
      {state.message ? (
        <Alert variant="success">
          {state.message}
          {state.invitePath ? (
            <p className="mt-2 break-all font-mono text-xs">
              <a className="underline" href={state.invitePath}>
                {state.invitePath}
              </a>
            </p>
          ) : null}
        </Alert>
      ) : null}
      <input type="hidden" name="businessId" value={businessId} />
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
        <div className="flex-1 space-y-2">
          <Label htmlFor="staff-email">Teammate email</Label>
          <Input id="staff-email" name="email" type="email" required placeholder="priya@salon.com" />
        </div>
        <div className="space-y-2">
          <Label htmlFor="staff-role">Role</Label>
          <select
            id="staff-role"
            name="role"
            defaultValue="staff"
            className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm"
          >
            <option value="staff">Staff</option>
            <option value="owner">Owner</option>
          </select>
        </div>
        <Button type="submit" disabled={pending}>
          {pending ? "Inviting…" : "Invite"}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        Staff can manage bookings and conversations. Owners can also change settings, broadcast,
        manage staff and billing.
      </p>
    </form>
  );
}
