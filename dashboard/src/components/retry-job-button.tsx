"use client";

import * as React from "react";
import { useActionState } from "react";

import { retryOutboxAction, type ActionState } from "@/actions/bookings";
import { Button } from "@/components/ui/button";

const initialState: ActionState = {};

export function RetryJobButton({ jobId }: { jobId: number }) {
  const [state, formAction, pending] = useActionState(retryOutboxAction, initialState);

  return (
    <div className="flex flex-col items-end gap-1">
      <form action={formAction}>
        <input type="hidden" name="id" value={jobId} />
        <Button type="submit" variant="outline" size="sm" disabled={pending}>
          {pending ? "Requeueing…" : "Retry"}
        </Button>
      </form>
      {state.error ? (
        <p className="max-w-[16rem] text-right text-[11px] leading-snug text-red-600 dark:text-red-400">
          {state.error}
        </p>
      ) : null}
    </div>
  );
}
