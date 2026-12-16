"use server";

import { redirect } from "next/navigation";

import { apiBase, apiSend } from "@/lib/api";
import { destroySessionCookie, getSession, requireSession } from "@/lib/auth";

export interface AccountState {
  error?: string;
}

/**
 * Close a business: the API deletes all of its rows after the owner types the
 * exact name, then this session is revoked and the cookie cleared.
 */
export async function deleteBusinessAction(_prev: AccountState, formData: FormData): Promise<AccountState> {
  await requireSession();
  const businessId = Number(formData.get("businessId"));
  const confirm = String(formData.get("confirm") ?? "").trim();
  if (!Number.isInteger(businessId) || businessId <= 0) return { error: "Invalid business id." };
  if (!confirm) return { error: "Type the business name to confirm." };

  const result = await apiSend("DELETE", `/admin/businesses/${businessId}`, { confirm });
  if (!result.ok) {
    if (result.status === 403) return { error: "Only an owner can delete this business." };
    return { error: result.error };
  }

  const session = await getSession();
  if (session) {
    await fetch(`${apiBase()}/auth/logout`, {
      method: "POST",
      headers: { authorization: `Bearer ${session.token}` },
      signal: AbortSignal.timeout(4000),
    }).catch(() => null);
  }
  await destroySessionCookie();
  redirect("/login");
}
