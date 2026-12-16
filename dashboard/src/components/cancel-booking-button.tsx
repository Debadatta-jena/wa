"use client";

import * as React from "react";
import { useActionState } from "react";

import { cancelBookingAction, type ActionState } from "@/actions/bookings";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";

interface CancelBookingButtonProps {
  bookingId: number;
  customer: string;
  service: string;
  when: string;
}

const initialState: ActionState = {};

export function CancelBookingButton({ bookingId, customer, service, when }: CancelBookingButtonProps) {
  const [open, setOpen] = React.useState(false);
  const [state, formAction, pending] = useActionState(cancelBookingAction, initialState);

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
        title="Cancel this booking?"
        description="This marks the booking as cancelled. The customer is not messaged automatically."
        footer={
          <>
            <Button variant="outline" onClick={() => setOpen(false)} disabled={pending}>
              Keep booking
            </Button>
            <form action={formAction}>
              <input type="hidden" name="id" value={bookingId} />
              <Button type="submit" variant="destructive" disabled={pending}>
                {pending ? "Cancelling…" : "Yes, cancel"}
              </Button>
            </form>
          </>
        }
      >
        {state.error ? <Alert variant="error">{state.error}</Alert> : null}
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded-md border bg-muted/30 p-3 text-sm">
          <dt className="text-muted-foreground">Customer</dt>
          <dd className="font-medium">{customer}</dd>
          <dt className="text-muted-foreground">Service</dt>
          <dd>{service}</dd>
          <dt className="text-muted-foreground">When</dt>
          <dd>{when}</dd>
        </dl>
      </Dialog>
    </>
  );
}
