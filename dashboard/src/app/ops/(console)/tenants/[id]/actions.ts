"use server";

import { revalidatePath } from "next/cache";

import { requireOpsSession } from "@/lib/ops-auth";
import {
  updatePlatformTenantSubscription,
  type TenantSubscriptionUpdate,
} from "@/lib/platform";

export interface TenantPlanState {
  error?: string;
  ok?: string;
}

/**
 * Assisted-sales controls: an operator can change the plan/status, comp access
 * or extend a trial. The API audits every change with the previous values.
 */
export async function updateTenantPlanAction(
  _prev: TenantPlanState,
  formData: FormData,
): Promise<TenantPlanState> {
  await requireOpsSession();
  const id = Number(formData.get("businessId"));
  if (!Number.isInteger(id) || id <= 0) return { error: "Invalid tenant id." };

  const intent = String(formData.get("intent") ?? "");
  const reason = String(formData.get("reason") ?? "").trim();
  const body: TenantSubscriptionUpdate = {};

  if (intent === "plan") {
    const plan = String(formData.get("plan") ?? "").trim();
    if (!plan) return { error: "Choose a plan." };
    body.plan = plan;
    const status = String(formData.get("subscription_status") ?? "").trim();
    if (status) body.subscription_status = status === "none" ? null : status;
  } else if (intent === "extend") {
    const days = Number(formData.get("days"));
    if (!Number.isInteger(days) || days < 1 || days > 365) {
      return { error: "Days must be a whole number between 1 and 365." };
    }
    body.extend_trial_days = days;
  } else {
    return { error: "Unknown action." };
  }
  if (reason) body.reason = reason.slice(0, 200);

  const result = await updatePlatformTenantSubscription(id, body);
  if (!result.ok) return { error: result.error };
  revalidatePath(`/ops/tenants/${id}`);
  return {
    ok: `Saved: plan ${result.data.plan}, status ${result.data.subscription_status ?? "none"}.`,
  };
}
