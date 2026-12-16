"use client";

import * as React from "react";
import { useActionState } from "react";

import type { ActionState } from "@/actions/bookings";
import { resumeBotAction } from "@/actions/messages";
import { Button } from "@/components/ui/button";

const initialState: ActionState = {};

interface ResumeBotButtonProps {
  businessId: number;
  phone: string;
}

export function ResumeBotButton({ businessId, phone }: ResumeBotButtonProps) {
  const [state, formAction, pending] = useActionState(resumeBotAction, initialState);

  return (
    <div className="flex flex-col items-end gap-1">
      <form action={formAction}>
        <input type="hidden" name="businessId" value={businessId} />
        <input type="hidden" name="phone" value={phone} />
        <Button type="submit" variant="outline" size="sm" disabled={pending}>
          {pending ? "Resuming…" : "Hand back to bot"}
        </Button>
      </form>
      {state.error ? (
        <p className="text-right text-[11px] leading-snug text-red-600 dark:text-red-400">
          {state.error}
        </p>
      ) : null}
    </div>
  );
}
