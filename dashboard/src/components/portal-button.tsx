"use client";

import * as React from "react";
import { useActionState } from "react";

import { openPortalAction, type BillingState } from "@/actions/billing";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";

const initialState: BillingState = {};

export function PortalButton({ businessId, disabled }: { businessId: number; disabled?: boolean }) {
  const [state, formAction, pending] = useActionState(openPortalAction, initialState);

  return (
    <div className="space-y-2">
      {state.error ? <Alert variant="warning">{state.error}</Alert> : null}
      <form action={formAction}>
        <input type="hidden" name="businessId" value={businessId} />
        <Button type="submit" variant="outline" disabled={pending || disabled}>
          {pending ? "Opening portal…" : "Manage billing in Stripe"}
        </Button>
      </form>
    </div>
  );
}
