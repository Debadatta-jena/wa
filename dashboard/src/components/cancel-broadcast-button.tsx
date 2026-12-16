"use client";

import * as React from "react";
import { useActionState } from "react";

import { cancelBroadcastAction } from "@/actions/broadcasts";
import type { ActionState } from "@/actions/bookings";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";

interface CancelBroadcastButtonProps {
  businessId: number;
  broadcastId: number;
  name: string;
  total: number;
}

const initialState: ActionState = {};

export function CancelBroadcastButton({
  businessId,
  broadcastId,
  name,
  total,
}: CancelBroadcastButtonProps) {
  const [open, setOpen] = React.useState(false);
  const [state, formAction, pending] = useActionState(cancelBroadcastAction, initialState);

  React.useEffect(() => {
    if (state.ok) setOpen(false);
  }, [state.ok]);

  return (
    <>
      <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
        Cancel
      </Button>
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title="Cancel this campaign?"
        description="Recipients still waiting in the outbox are skipped. Messages already handed to WhatsApp cannot be recalled."
        footer={
          <>
            <Button variant="outline" onClick={() => setOpen(false)} disabled={pending}>
              Keep sending
            </Button>
            <form action={formAction}>
              <input type="hidden" name="businessId" value={businessId} />
              <input type="hidden" name="id" value={broadcastId} />
              <Button type="submit" variant="destructive" disabled={pending}>
                {pending ? "Cancelling…" : "Yes, cancel"}
              </Button>
            </form>
          </>
        }
      >
        {state.error ? <Alert variant="error">{state.error}</Alert> : null}
        <p className="text-sm">
          <span className="font-medium">{name}</span> · {total} recipient
          {total === 1 ? "" : "s"}
        </p>
      </Dialog>
    </>
  );
}
