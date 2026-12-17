import type { Metadata } from "next";

import { PageHeader } from "@/components/page-header";
import { PortalButton } from "@/components/portal-button";
import { UpgradeButton } from "@/components/upgrade-button";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { apiGet, apiGetCached } from "@/lib/api";
import { getPrimaryBusiness } from "@/lib/data";
import { formatDateTime } from "@/lib/format";
import type { PlanCatalogue } from "@/lib/types";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Billing",
};

interface BillingInfo {
  plan: string;
  subscription_status: string | null;
  trial_ends_at: number | null;
  entitlement: { active: boolean; reason: string; trial_days_left?: number };
  configured: boolean;
  portal_available?: boolean;
  limits?: { staff: number; contacts: number; broadcasts_per_month: number };
  usage?: { staff: number; contacts: number; broadcasts_this_month: number };
}

function statusVariant(status: string | null): "success" | "warning" | "destructive" | "secondary" {
  switch (status) {
    case "active":
    case "trialing":
      return "success";
    case "past_due":
    case "unpaid":
      return "warning";
    case "canceled":
      return "destructive";
    default:
      return "secondary";
  }
}

export default async function BillingPage() {
  const { business, reachable, error } = await getPrimaryBusiness();

  if (!business) {
    return (
      <>
        <PageHeader title="Billing" description="Plan, trial and subscription." />
        <Alert variant={reachable ? "warning" : "error"} title={reachable ? "No business found" : "API unreachable"}>
          {reachable ? "Create a business first." : error ?? "Could not reach the API server."}
        </Alert>
      </>
    );
  }

  if (business.role !== "owner") {
    return (
      <>
        <PageHeader title="Billing" description="Plan, trial and subscription." />
        <Alert variant="warning" title="Owner access required">
          Only an owner can see billing information.
        </Alert>
      </>
    );
  }

  const result = await apiGet<BillingInfo>(`/admin/businesses/${business.id}/billing`);
  if (!result.ok) {
    return (
      <>
        <PageHeader title="Billing" description="Plan, trial and subscription." />
        <Alert variant="error" title="Billing information unavailable">
          {result.error}
        </Alert>
      </>
    );
  }

  const billing = result.data;
  const trialLeft = billing.entitlement?.trial_days_left;
  const plansResult = await apiGetCached<PlanCatalogue>("/public/plans", 60);
  const upgradePlans = plansResult.ok
    ? plansResult.data.plans.filter((plan) => plan.id === "starter" || plan.id === "pro")
    : [];

  return (
    <>
      <PageHeader title="Billing" description="Plan, trial and subscription for this business." />

      <Card className="mb-5">
        <CardHeader>
          <CardTitle>Current plan</CardTitle>
          <CardDescription>Payments are handled by Stripe when configured.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 text-sm sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <p className="text-xs uppercase tracking-wide text-muted-foreground">Plan</p>
            <p className="mt-0.5 font-medium capitalize">{billing.plan || "free"}</p>
          </div>
          <div>
            <p className="text-xs uppercase tracking-wide text-muted-foreground">Subscription</p>
            <p className="mt-0.5">
              <Badge variant={statusVariant(billing.subscription_status)}>
                {billing.subscription_status ?? "none"}
              </Badge>
            </p>
          </div>
          <div>
            <p className="text-xs uppercase tracking-wide text-muted-foreground">Trial ends</p>
            <p className="mt-0.5 font-medium">
              {billing.trial_ends_at ? formatDateTime(billing.trial_ends_at) : "—"}
              {typeof trialLeft === "number" ? (
                <span className="text-muted-foreground"> ({trialLeft} days left)</span>
              ) : null}
            </p>
          </div>
          <div>
            <p className="text-xs uppercase tracking-wide text-muted-foreground">Access</p>
            <p className="mt-0.5 font-medium">{billing.entitlement?.active ? "Active" : "Inactive"}</p>
            <p className="text-xs text-muted-foreground">{billing.entitlement?.reason}</p>
          </div>
        </CardContent>
      </Card>

      {!billing.entitlement?.active ? (
        <Alert variant="warning" title="Trial ended" className="mb-5">
          Your data stays safe, but new bookings, broadcasts and messages should be resumed by
          upgrading.
        </Alert>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>Subscription</CardTitle>
          <CardDescription>
            {billing.configured
              ? "You will be redirected to Stripe Checkout."
              : "Stripe is not configured on this server yet, so checkout is disabled."}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {upgradePlans.length ? (
            <div className="grid gap-3 sm:grid-cols-2">
              {upgradePlans.map((plan) => (
                <div key={plan.id} className="rounded-md border p-4">
                  <div className="flex items-baseline justify-between gap-2">
                    <p className="font-medium">{plan.name}</p>
                    <span className="text-sm text-muted-foreground">
                      {plan.price_label ?? "Pricing on request"}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {plan.limits.staff} team · {plan.limits.contacts.toLocaleString()} contacts ·{" "}
                    {plan.limits.broadcasts_per_month} campaigns/mo
                  </p>
                  <div className="mt-3">
                    <UpgradeButton
                      businessId={business.id}
                      plan={plan.id}
                      label={plan.checkout ? `Choose ${plan.name}` : `${plan.name} unavailable`}
                      disabled={!billing.configured || !plan.checkout}
                    />
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <UpgradeButton businessId={business.id} disabled={!billing.configured} />
          )}
          {billing.portal_available ? (
            <PortalButton businessId={business.id} disabled={!billing.configured} />
          ) : null}
        </CardContent>
      </Card>

      {billing.limits && billing.usage ? (
        <Card className="mt-5">
          <CardHeader>
            <CardTitle>Plan usage</CardTitle>
            <CardDescription>
              Limits for the {billing.plan || "free"} plan. Existing data stays accessible if you
              downgrade; new resources above the limit are blocked until you upgrade.
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4 text-sm sm:grid-cols-3">
            <div>
              <p className="text-xs uppercase tracking-wide text-muted-foreground">Team members</p>
              <p className="mt-0.5 font-medium tabular-nums">
                {billing.usage.staff} / {billing.limits.staff}
              </p>
            </div>
            <div>
              <p className="text-xs uppercase tracking-wide text-muted-foreground">Contacts</p>
              <p className="mt-0.5 font-medium tabular-nums">
                {billing.usage.contacts.toLocaleString()} / {billing.limits.contacts.toLocaleString()}
              </p>
            </div>
            <div>
              <p className="text-xs uppercase tracking-wide text-muted-foreground">Broadcasts this month</p>
              <p className="mt-0.5 font-medium tabular-nums">
                {billing.usage.broadcasts_this_month} / {billing.limits.broadcasts_per_month}
              </p>
            </div>
          </CardContent>
        </Card>
      ) : null}
    </>
  );
}
