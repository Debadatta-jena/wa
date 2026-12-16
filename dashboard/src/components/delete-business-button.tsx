"use client";

import * as React from "react";
import { useActionState } from "react";

import { deleteBusinessAction, type AccountState } from "@/actions/account";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

const initialState: AccountState = {};

export function DeleteBusinessButton({
  businessId,
  businessName,
}: {
  businessId: number;
  businessName: string;
}) {
  const [open, setOpen] = React.useState(false);
  const [state, formAction, pending] = useActionState(deleteBusinessAction, initialState);

  return (
    <>
      <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
        Delete this business…
      </Button>
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title="Delete this business permanently?"
        description="Every booking, contact, message, campaign and staff membership for this business is deleted. This cannot be undone. Export your data first."
        footer={
          <>
            <Button variant="outline" onClick={() => setOpen(false)} disabled={pending}>
              Keep it
            </Button>
            <Button type="submit" form="delete-business-form" variant="destructive" disabled={pending}>
              {pending ? "Deleting…" : "Delete permanently"}
            </Button>
          </>
        }
      >
        {state.error ? <Alert variant="error">{state.error}</Alert> : null}
        <form id="delete-business-form" action={formAction} className="space-y-2">
          <input type="hidden" name="businessId" value={businessId} />
          <Label htmlFor="delete-confirm">
            Type <span className="font-semibold text-foreground">{businessName}</span> to confirm
          </Label>
          <Input id="delete-confirm" name="confirm" autoComplete="off" required />
        </form>
      </Dialog>
    </>
  );
}
