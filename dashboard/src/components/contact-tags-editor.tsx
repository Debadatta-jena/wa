"use client";

import * as React from "react";
import { useActionState } from "react";

import { setContactTagsAction } from "@/actions/contacts";
import type { ActionState } from "@/actions/bookings";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

interface ContactTagsEditorProps {
  businessId: number;
  phone: string;
  contactLabel: string;
  tags: string[];
  suggestions: string[];
}

const initialState: ActionState = {};

export function ContactTagsEditor({
  businessId,
  phone,
  contactLabel,
  tags,
  suggestions,
}: ContactTagsEditorProps) {
  const [open, setOpen] = React.useState(false);
  const [state, formAction, pending] = useActionState(setContactTagsAction, initialState);
  const listId = React.useId();

  React.useEffect(() => {
    if (state.ok) setOpen(false);
  }, [state.ok]);

  return (
    <>
      <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
        {tags.length ? "Edit tags" : "Add tags"}
      </Button>
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title="Contact tags"
        description="Tags group customers for filtering and targeted broadcast campaigns. They never affect consent."
        footer={
          <>
            <Button variant="outline" onClick={() => setOpen(false)} disabled={pending}>
              Cancel
            </Button>
            <Button type="submit" form="contact-tags-form" disabled={pending}>
              {pending ? "Saving…" : "Save tags"}
            </Button>
          </>
        }
      >
        <form id="contact-tags-form" action={formAction} className="space-y-4">
          <input type="hidden" name="businessId" value={businessId} />
          <input type="hidden" name="phone" value={phone} />

          {state.error ? <Alert variant="error">{state.error}</Alert> : null}

          <p className="text-sm">
            <span className="font-medium">{contactLabel}</span>
            <span className="block text-muted-foreground">{phone}</span>
          </p>

          <div className="space-y-2">
            <Label htmlFor="contact-tags">Tags (comma-separated)</Label>
            <Input
              id="contact-tags"
              name="tags"
              key={tags.join("|")}
              defaultValue={tags.join(", ")}
              list={listId}
              placeholder="vip, repeat customer"
              autoComplete="off"
            />
            <datalist id={listId}>
              {suggestions.map((tag) => (
                <option key={tag} value={tag} />
              ))}
            </datalist>
            <p className="text-xs text-muted-foreground">
              Lowercase letters, numbers, spaces, dashes and underscores. Saving replaces all
              current tags; submit an empty field to clear them.
            </p>
          </div>
        </form>
      </Dialog>
    </>
  );
}
