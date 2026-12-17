"use client";

import * as React from "react";
import { useActionState, useEffect, useRef } from "react";

import type { ActionState } from "@/actions/bookings";
import { createCannedResponseAction, deleteCannedResponseAction } from "@/actions/messages";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { CannedResponse } from "@/lib/types";

const initialState: ActionState = {};

function DeleteCannedForm({ businessId, cannedId }: { businessId: number; cannedId: number }) {
  const [state, formAction, pending] = useActionState(deleteCannedResponseAction, initialState);
  return (
    <form action={formAction} className="flex flex-col items-end gap-1">
      <input type="hidden" name="businessId" value={businessId} />
      <input type="hidden" name="cannedId" value={cannedId} />
      <Button type="submit" variant="ghost" size="sm" disabled={pending}>
        {pending ? "Deleting…" : "Delete"}
      </Button>
      {state.error ? (
        <p className="text-[11px] text-red-600 dark:text-red-400">{state.error}</p>
      ) : null}
    </form>
  );
}

interface CannedResponseManagerProps {
  businessId: number;
  items: CannedResponse[];
}

/** Create and remove reusable replies used in the conversations composer. */
export function CannedResponseManager({ businessId, items }: CannedResponseManagerProps) {
  const [state, formAction, pending] = useActionState(createCannedResponseAction, initialState);
  const formRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    if (state.ok) formRef.current?.reset();
  }, [state.ok, state.message]);

  return (
    <div className="space-y-5">
      <form ref={formRef} action={formAction} className="space-y-3 rounded-lg border p-4">
        <input type="hidden" name="businessId" value={businessId} />
        <div className="space-y-2">
          <Label htmlFor="canned-title" className="text-xs">
            Shortcut title
          </Label>
          <Input
            id="canned-title"
            name="title"
            required
            maxLength={80}
            placeholder="Opening hours"
            autoComplete="off"
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="canned-body" className="text-xs">
            Reply text
          </Label>
          <Textarea
            id="canned-body"
            name="body"
            required
            rows={3}
            maxLength={4096}
            placeholder="We are open Monday to Saturday, 9am to 6pm."
          />
        </div>
        <div className="flex items-center justify-between gap-2">
          <p className="text-[11px] text-muted-foreground">
            {state.error ? (
              <span className="text-red-600 dark:text-red-400">{state.error}</span>
            ) : state.ok ? (
              <span className="text-emerald-600 dark:text-emerald-400">{state.message}</span>
            ) : (
              "Staff can insert these in one click while replying."
            )}
          </p>
          <Button type="submit" size="sm" disabled={pending}>
            {pending ? "Saving…" : "Save reply"}
          </Button>
        </div>
      </form>

      {items.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          No canned replies yet. Save your most common answers above.
        </p>
      ) : (
        <ul className="divide-y rounded-lg border">
          {items.map((item) => (
            <li key={item.id} className="flex items-start justify-between gap-3 p-4">
              <div className="min-w-0">
                <p className="text-sm font-medium">{item.title}</p>
                <p className="mt-1 whitespace-pre-wrap break-words text-xs text-muted-foreground">
                  {item.body}
                </p>
              </div>
              <DeleteCannedForm businessId={businessId} cannedId={item.id} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
