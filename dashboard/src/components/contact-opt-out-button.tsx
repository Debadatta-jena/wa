"use client";

import * as React from "react";
import { useActionState } from "react";

import { setContactOptOutAction, type ActionState } from "@/actions/bookings";
import { Button } from "@/components/ui/button";

const initialState: ActionState = {};

interface ContactOptOutButtonProps {
  businessId: number;
  phone: string;
  optedOut: boolean;
}

export function ContactOptOutButton({ businessId, phone, optedOut }: ContactOptOutButtonProps) {
  const [state, formAction, pending] = useActionState(setContactOptOutAction, initialState);

  return (
    <div className="flex flex-col items-end gap-1">
      <form action={formAction}>
        <input type="hidden" name="businessId" value={businessId} />
        <input type="hidden" name="phone" value={phone} />
        <input type="hidden" name="opted_out" value={optedOut ? "false" : "true"} />
        <Button
          type="submit"
          variant="outline"
          size="sm"
          disabled={pending}
          className={optedOut ? undefined : "text-red-700 hover:text-red-800 dark:text-red-400"}
        >
          {pending ? "Saving…" : optedOut ? "Opt back in" : "Opt out"}
        </Button>
      </form>
      {state.error ? (
        <p className="max-w-[18rem] text-right text-[11px] leading-snug text-red-600 dark:text-red-400">
          {state.error}
        </p>
      ) : null}
    </div>
  );
}
