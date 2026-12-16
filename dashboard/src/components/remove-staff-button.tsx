"use client";

import * as React from "react";
import { useActionState } from "react";

import { removeStaffAction, type StaffState } from "@/actions/staff";
import { Button } from "@/components/ui/button";

const initialState: StaffState = {};

export function RemoveStaffButton({
  businessId,
  userId,
  label,
}: {
  businessId: number;
  userId: number;
  label: string;
}) {
  const [state, formAction, pending] = useActionState(removeStaffAction, initialState);

  return (
    <form action={formAction} className="inline-flex items-center gap-2">
      <input type="hidden" name="businessId" value={businessId} />
      <input type="hidden" name="userId" value={userId} />
      <Button type="submit" variant="outline" size="sm" disabled={pending}>
        {pending ? "Removing…" : "Remove"}
      </Button>
      {state.error ? <span className="text-xs text-destructive">{state.error}</span> : null}
      <span className="sr-only">{label}</span>
    </form>
  );
}
