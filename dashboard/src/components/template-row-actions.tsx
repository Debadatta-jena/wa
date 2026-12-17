"use client";

import { useActionState } from "react";

import {
  deleteTemplateAction,
  submitTemplateAction,
  syncTemplatesForBusinessAction,
} from "@/actions/templates";
import type { ActionState } from "@/actions/bookings";
import { Button } from "@/components/ui/button";

const initialState: ActionState = {};

export function TemplateRowActions({
  businessId,
  templateId,
  canSubmit,
  canDelete,
}: {
  businessId: number;
  templateId: number;
  canSubmit: boolean;
  canDelete: boolean;
}) {
  const [submitState, submitAction, submitPending] = useActionState(
    submitTemplateAction,
    initialState,
  );
  const [deleteState, deleteAction, deletePending] = useActionState(
    deleteTemplateAction,
    initialState,
  );
  const error = submitState.error ?? deleteState.error;

  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      {error ? <span className="text-xs text-red-600 dark:text-red-400">{error}</span> : null}
      {canSubmit ? (
        <form action={submitAction}>
          <input type="hidden" name="businessId" value={businessId} />
          <input type="hidden" name="id" value={templateId} />
          <Button type="submit" size="sm" variant="outline" disabled={submitPending}>
            {submitPending ? "Submitting…" : "Submit to Meta"}
          </Button>
        </form>
      ) : null}
      {canDelete ? (
        <form action={deleteAction}>
          <input type="hidden" name="businessId" value={businessId} />
          <input type="hidden" name="id" value={templateId} />
          <Button type="submit" size="sm" variant="ghost" disabled={deletePending}>
            {deletePending ? "Deleting…" : "Delete"}
          </Button>
        </form>
      ) : null}
    </div>
  );
}

export function TemplateSyncButton({ businessId }: { businessId: number }) {
  const [state, action, pending] = useActionState(syncTemplatesForBusinessAction, initialState);
  return (
    <form action={action} className="flex items-center gap-2">
      <input type="hidden" name="businessId" value={businessId} />
      {state.error ? (
        <span className="text-xs text-red-600 dark:text-red-400">{state.error}</span>
      ) : null}
      {state.ok && state.message ? (
        <span className="hidden text-xs text-muted-foreground sm:inline">{state.message}</span>
      ) : null}
      <Button type="submit" size="sm" variant="outline" disabled={pending}>
        {pending ? "Syncing…" : "Sync from Meta"}
      </Button>
    </form>
  );
}
