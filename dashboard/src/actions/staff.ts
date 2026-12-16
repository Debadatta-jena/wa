"use server";

import { revalidatePath } from "next/cache";

import { apiSend } from "@/lib/api";
import { requireSession } from "@/lib/auth";

export interface StaffState {
  ok?: boolean;
  error?: string;
  message?: string;
  invitePath?: string;
}

function positiveId(value: FormDataEntryValue | null): number | null {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
}

export async function inviteStaffAction(_prev: StaffState, formData: FormData): Promise<StaffState> {
  await requireSession();
  const businessId = positiveId(formData.get("businessId"));
  const email = String(formData.get("email") ?? "").trim();
  const role = formData.get("role") === "owner" ? "owner" : "staff";
  if (!businessId || !email) return { error: "Enter the email of the person you want to invite." };

  const result = await apiSend<{
    member?: { email?: string };
    invitation?: { email?: string };
    invite_path?: string;
  }>("POST", `/admin/businesses/${businessId}/staff`, { email, role });
  if (!result.ok) {
    if (result.status === 403) return { error: "Only an owner can invite staff." };
    if (result.notFound) return { error: "This business no longer exists." };
    return { error: result.error };
  }

  revalidatePath("/staff");
  const invitePath = typeof result.data?.invite_path === "string" ? result.data.invite_path : undefined;
  return {
    ok: true,
    invitePath,
    message: invitePath
      ? "Invitation created. Share the link below with your teammate."
      : "Existing account added to this business.",
  };
}

export async function removeStaffAction(_prev: StaffState, formData: FormData): Promise<StaffState> {
  await requireSession();
  const businessId = positiveId(formData.get("businessId"));
  const userId = positiveId(formData.get("userId"));
  if (!businessId || !userId) return { error: "Invalid staff member." };

  const result = await apiSend("POST", `/admin/businesses/${businessId}/staff/${userId}/remove`);
  if (!result.ok) {
    if (result.status === 403) return { error: "Only an owner can remove staff." };
    if (result.notFound) return { error: "This person is no longer a member." };
    return { error: result.error };
  }
  revalidatePath("/staff");
  return { ok: true, message: "Access removed." };
}
