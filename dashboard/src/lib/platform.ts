import "server-only";

import { apiRequest } from "@/lib/api";
import type {
  PlatformAccounts,
  PlatformBilling,
  PlatformOverview,
  PlatformTenantDetail,
} from "@/lib/types";

/**
 * Operator console reads. They authenticate with the platform admin key
 * (DASHBOARD_KEY) server-side; the API rejects tenant sessions on these paths.
 * Every page is force-dynamic, so no caching is involved.
 */

export function getPlatformOverview() {
  return apiRequest<PlatformOverview>("/admin/platform/overview", { auth: "key" });
}

export function getPlatformAccounts() {
  return apiRequest<PlatformAccounts>("/admin/platform/accounts", { auth: "key" });
}

export function getPlatformBilling() {
  return apiRequest<PlatformBilling>("/admin/platform/billing", { auth: "key" });
}

export function getPlatformTenant(id: number, window: { days?: number; from?: number; to?: number } = {}) {
  const search = new URLSearchParams();
  if (window.days) search.set("days", String(window.days));
  if (window.from) search.set("from", String(window.from));
  if (window.to) search.set("to", String(window.to));
  const suffix = search.toString();
  return apiRequest<PlatformTenantDetail>(`/admin/platform/tenants/${id}${suffix ? `?${suffix}` : ""}`, {
    auth: "key",
  });
}

export interface TenantSubscriptionUpdate {
  plan?: string;
  subscription_status?: string | null;
  trial_ends_at?: number | null;
  extend_trial_days?: number;
  reason?: string;
}

export interface TenantSubscriptionResult {
  id: number;
  plan: string;
  subscription_status: string | null;
  trial_ends_at: number | null;
}

/** Assisted sales: set a plan/status, comp an account or extend a trial. */
export function updatePlatformTenantSubscription(id: number, body: TenantSubscriptionUpdate) {
  return apiRequest<TenantSubscriptionResult>(`/admin/platform/tenants/${id}/subscription`, {
    method: "PATCH",
    body,
    auth: "key",
  });
}
