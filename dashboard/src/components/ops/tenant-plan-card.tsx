"use client";

import * as React from "react";
import { useActionState } from "react";

import { updateTenantPlanAction, type TenantPlanState } from "@/app/ops/(console)/tenants/[id]/actions";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatDateTime } from "@/lib/format";

const initialState: TenantPlanState = {};

const PLANS = ["trial", "starter", "pro", "free"] as const;
const STATUSES = ["active", "trialing", "past_due", "canceled", "unpaid"] as const;

/**
 * Operator-only plan controls for assisted sales. Every change is audited by
 * the API with the previous values and the reason entered here.
 */
export function TenantPlanCard({
  businessId,
  plan,
  subscriptionStatus,
  trialEndsAt,
}: {
  businessId: number;
  plan: string;
  subscriptionStatus: string | null;
  trialEndsAt: number | null;
}) {
  const [state, formAction, pending] = useActionState(updateTenantPlanAction, initialState);

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Plan controls</CardTitle>
        <CardDescription>
          Assisted sales: set the plan or subscription status, or give the tenant more trial
          time. Changes are audited. Stripe subscriptions can overwrite these values on the next
          webhook, so prefer the Stripe portal for paying customers.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        {state.error ? <Alert variant="error">{state.error}</Alert> : null}
        {state.ok ? <Alert variant="success">{state.ok}</Alert> : null}

        <div className="grid gap-3 text-xs text-muted-foreground sm:grid-cols-3">
          <p>
            Current plan: <span className="font-medium capitalize text-foreground">{plan}</span>
          </p>
          <p>
            Status:{" "}
            <span className="font-medium capitalize text-foreground">{subscriptionStatus ?? "none"}</span>
          </p>
          <p>
            Trial ends:{" "}
            <span className="font-medium text-foreground">
              {trialEndsAt ? formatDateTime(trialEndsAt) : "not set"}
            </span>
          </p>
        </div>

        <form action={formAction} className="grid gap-3 rounded-md border p-4 sm:grid-cols-2">
          <input type="hidden" name="businessId" value={businessId} />
          <input type="hidden" name="intent" value="plan" />
          <div className="space-y-1">
            <Label htmlFor="plan">Plan</Label>
            <select
              id="plan"
              name="plan"
              defaultValue={plan}
              className="h-9 w-full rounded-md border bg-background px-2 text-sm"
            >
              {PLANS.map((option) => (
                <option key={option} value={option} className="capitalize">
                  {option}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="subscription_status">Subscription status</Label>
            <select
              id="subscription_status"
              name="subscription_status"
              defaultValue=""
              className="h-9 w-full rounded-md border bg-background px-2 text-sm"
            >
              <option value="">Leave unchanged</option>
              {STATUSES.map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
              <option value="none">none (clear)</option>
            </select>
          </div>
          <div className="space-y-1 sm:col-span-2">
            <Label htmlFor="plan-reason">Reason (optional, stored in the audit log)</Label>
            <Input id="plan-reason" name="reason" maxLength={200} placeholder="e.g. signed via sales call" />
          </div>
          <div className="sm:col-span-2">
            <Button type="submit" disabled={pending}>
              {pending ? "Saving…" : "Save plan change"}
            </Button>
          </div>
        </form>

        <form action={formAction} className="grid gap-3 rounded-md border p-4 sm:grid-cols-2">
          <input type="hidden" name="businessId" value={businessId} />
          <input type="hidden" name="intent" value="extend" />
          <div className="space-y-1">
            <Label htmlFor="trial-days">Extend trial by (days)</Label>
            <Input
              id="trial-days"
              name="days"
              type="number"
              min={1}
              max={365}
              defaultValue={14}
              className="w-32"
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="trial-reason">Reason (optional)</Label>
            <Input id="trial-reason" name="reason" maxLength={200} placeholder="e.g. onboarding delay" />
          </div>
          <div className="sm:col-span-2">
            <Button type="submit" variant="outline" disabled={pending}>
              {pending ? "Saving…" : "Extend trial"}
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
