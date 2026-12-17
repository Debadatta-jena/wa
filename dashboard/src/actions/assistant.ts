"use server";

import { revalidatePath } from "next/cache";

import type { ActionState } from "@/actions/bookings";
import { apiSend } from "@/lib/api";
import { requireSession } from "@/lib/auth";

/** Add a curated knowledge-base answer for the bot. */
export async function createKnowledgeAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  await requireSession();
  const businessId = Number(formData.get("businessId"));
  if (!Number.isInteger(businessId) || businessId <= 0) return { error: "Invalid business." };

  const question = String(formData.get("question") ?? "").trim();
  const answer = String(formData.get("answer") ?? "").trim();
  const keywords = String(formData.get("keywords") ?? "")
    .split(/[\r\n,]+/)
    .map((value) => value.trim())
    .filter(Boolean);
  if (!question) return { error: "Enter the customer question." };
  if (!answer) return { error: "Enter the answer." };

  const result = await apiSend<{ id: number }>(
    "POST",
    `/admin/businesses/${businessId}/knowledge`,
    { question, answer, keywords },
  );
  if (!result.ok) {
    if (result.notFound) return { error: "Knowledge base is not available on this API version yet." };
    return { error: result.error };
  }
  revalidatePath("/knowledge");
  return { ok: true, message: "Knowledge entry saved. The bot will answer matching questions instantly." };
}

/** Update an existing knowledge entry. */
export async function updateKnowledgeAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  await requireSession();
  const businessId = Number(formData.get("businessId"));
  const id = Number(formData.get("id"));
  if (!Number.isInteger(businessId) || businessId <= 0 || !Number.isInteger(id) || id <= 0) {
    return { error: "Invalid entry." };
  }
  const keywords = String(formData.get("keywords") ?? "")
    .split(/[\r\n,]+/)
    .map((value) => value.trim())
    .filter(Boolean);
  const result = await apiSend(
    "PATCH",
    `/admin/businesses/${businessId}/knowledge/${id}`,
    {
      question: String(formData.get("question") ?? "").trim(),
      answer: String(formData.get("answer") ?? "").trim(),
      keywords,
    },
  );
  if (!result.ok) return { error: result.error };
  revalidatePath("/knowledge");
  return { ok: true, message: "Knowledge entry updated." };
}

export async function deleteKnowledgeAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  await requireSession();
  const businessId = Number(formData.get("businessId"));
  const id = Number(formData.get("id"));
  if (!Number.isInteger(businessId) || businessId <= 0 || !Number.isInteger(id) || id <= 0) {
    return { error: "Invalid entry." };
  }
  const result = await apiSend("DELETE", `/admin/businesses/${businessId}/knowledge/${id}`);
  if (!result.ok) return { error: result.error };
  revalidatePath("/knowledge");
  return { ok: true, message: "Knowledge entry deleted." };
}

/** Create a keyword flow: steps separated by blank lines, buttons on the last step. */
export async function createFlowAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  await requireSession();
  const businessId = Number(formData.get("businessId"));
  if (!Number.isInteger(businessId) || businessId <= 0) return { error: "Invalid business." };

  const name = String(formData.get("name") ?? "").trim();
  const keywords = String(formData.get("keywords") ?? "")
    .split(/[\r\n,]+/)
    .map((value) => value.trim())
    .filter(Boolean);
  const rawSteps = String(formData.get("steps") ?? "").trim();
  const buttons = String(formData.get("buttons") ?? "")
    .split(/[\r\n,|]+/)
    .map((value) => value.trim())
    .filter(Boolean);
  const bodies = rawSteps
    .split(/\r?\n\s*\r?\n/)
    .map((value) => value.trim())
    .filter(Boolean);
  if (!name) return { error: "Enter a flow name." };
  if (!keywords.length) return { error: "Add at least one trigger keyword." };
  if (!bodies.length) return { error: "Add at least one message step." };
  if (bodies.length > 5) return { error: "Use at most 5 message steps." };
  if (buttons.length > 3) return { error: "Use at most 3 quick-reply buttons." };

  const steps = bodies.map((body, index) =>
    index === bodies.length - 1 && buttons.length ? { body, buttons } : { body },
  );

  const result = await apiSend<{ id: number }>("POST", `/admin/businesses/${businessId}/flows`, {
    name,
    keywords,
    steps,
  });
  if (!result.ok) {
    if (result.notFound) return { error: "Flows are not available on this API version yet." };
    return { error: result.error };
  }
  revalidatePath("/flows");
  return { ok: true, message: "Flow saved and active." };
}

export async function toggleFlowAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  await requireSession();
  const businessId = Number(formData.get("businessId"));
  const id = Number(formData.get("id"));
  const active = String(formData.get("active") ?? "") === "1";
  if (!Number.isInteger(businessId) || businessId <= 0 || !Number.isInteger(id) || id <= 0) {
    return { error: "Invalid flow." };
  }
  const result = await apiSend("PATCH", `/admin/businesses/${businessId}/flows/${id}`, { active });
  if (!result.ok) return { error: result.error };
  revalidatePath("/flows");
  return { ok: true, message: active ? "Flow enabled." : "Flow paused." };
}

export async function deleteFlowAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  await requireSession();
  const businessId = Number(formData.get("businessId"));
  const id = Number(formData.get("id"));
  if (!Number.isInteger(businessId) || businessId <= 0 || !Number.isInteger(id) || id <= 0) {
    return { error: "Invalid flow." };
  }
  const result = await apiSend("DELETE", `/admin/businesses/${businessId}/flows/${id}`);
  if (!result.ok) return { error: result.error };
  revalidatePath("/flows");
  return { ok: true, message: "Flow deleted." };
}
