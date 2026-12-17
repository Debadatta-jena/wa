"use client";

import * as React from "react";
import { useActionState } from "react";

import { startCheckoutAction, type BillingState } from "@/actions/billing";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";

const initialState: BillingState = {};

export function UpgradeButton({
  businessId,
  plan,
  label,
  disabled,
}: {
  businessId: number;
  /** Optional plan id sent to the API (starter/pro). */
  plan?: string;
  label?: string;
  disabled?: boolean;
}) {
  const [state, formAction, pending] = useActionState(startCheckoutAction, initialState);

  return (
    <div className="space-y-2">
      {state.error ? <Alert variant="warning">{state.error}</Alert> : null}
      <form action={formAction}>
        <input type="hidden" name="businessId" value={businessId} />
        {plan ? <input type="hidden" name="plan" value={plan} /> : null}
        <Button type="submit" disabled={pending || disabled}>
          {pending ? "Opening checkout…" : label ?? "Upgrade plan"}
        </Button>
      </form>
    </div>
  );
}
