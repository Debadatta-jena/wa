"use server";

import { revalidatePath } from "next/cache";

import { apiSend } from "@/lib/api";
import { requireSession } from "@/lib/auth";

export async function revokeSessionAction(formData: FormData): Promise<void> {
  await requireSession();
  const sessionId = String(formData.get("sessionId") ?? "").trim();
  if (!/^[0-9a-f]{16}$/.test(sessionId)) return;
  await apiSend("DELETE", `/auth/sessions/${sessionId}`);
  revalidatePath("/settings");
}

export async function revokeOtherSessionsAction(): Promise<void> {
  await requireSession();
  await apiSend("POST", "/auth/sessions/revoke-others", {});
  revalidatePath("/settings");
}
