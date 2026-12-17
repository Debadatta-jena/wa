"use client";

import * as React from "react";
import { useActionState, useEffect, useRef } from "react";

import type { ActionState } from "@/actions/bookings";
import { addNoteAction } from "@/actions/messages";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { formatDateTime, relativeTime } from "@/lib/format";
import type { ConversationNote } from "@/lib/types";

const initialState: ActionState = {};

interface ConversationNotesProps {
  businessId: number;
  phone: string;
  notes: ConversationNote[];
  timezone?: string;
}

/** Internal team notes attached to a conversation. Never sent to the customer. */
export function ConversationNotes({ businessId, phone, notes, timezone }: ConversationNotesProps) {
  const [state, formAction, pending] = useActionState(addNoteAction, initialState);
  const formRef = useRef<HTMLFormElement>(null);
  const [now, setNow] = React.useState<number | null>(null);

  useEffect(() => {
    setNow(Date.now());
  }, []);

  useEffect(() => {
    if (state.ok) {
      formRef.current?.reset();
      setNow(Date.now());
    }
  }, [state.ok, state.message]);

  return (
    <div className="space-y-3">
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="text-sm font-semibold">Internal notes</h3>
        <p className="text-[11px] text-muted-foreground">
          Only your team sees these — never sent on WhatsApp.
        </p>
      </div>

      {notes.length === 0 ? (
        <p className="text-xs text-muted-foreground">No notes on this conversation yet.</p>
      ) : (
        <ul className="max-h-48 space-y-2 overflow-y-auto scrollbar-thin">
          {notes.map((note) => (
            <li key={note.id} className="rounded-md border bg-amber-50/60 px-3 py-2 text-sm dark:bg-amber-950/20">
              <p className="whitespace-pre-wrap break-words">{note.body}</p>
              <p className="mt-1 text-[11px] text-muted-foreground">
                {note.user_name || note.user_email || "Team"} ·{" "}
                {now === null
                  ? formatDateTime(note.created_at, timezone)
                  : relativeTime(note.created_at, now)}
              </p>
            </li>
          ))}
        </ul>
      )}

      <form ref={formRef} action={formAction} className="space-y-2">
        <input type="hidden" name="businessId" value={businessId} />
        <input type="hidden" name="phone" value={phone} />
        <Label htmlFor="conversation-note" className="text-xs">
          Add a note
        </Label>
        <Textarea
          id="conversation-note"
          name="body"
          rows={2}
          maxLength={4000}
          required
          placeholder="Context for the team (preferences, call outcome, follow-up)…"
        />
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] text-muted-foreground">
            {state.error ? (
              <span className="text-red-600 dark:text-red-400">{state.error}</span>
            ) : state.ok ? (
              <span className="text-emerald-600 dark:text-emerald-400">{state.message}</span>
            ) : null}
          </span>
          <Button type="submit" variant="outline" size="sm" disabled={pending}>
            {pending ? "Saving…" : "Add note"}
          </Button>
        </div>
      </form>
    </div>
  );
}
