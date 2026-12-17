"use client";

import * as React from "react";
import { useActionState } from "react";

import {
  createKnowledgeAction,
  deleteKnowledgeAction,
  updateKnowledgeAction,
} from "@/actions/assistant";
import type { ActionState } from "@/actions/bookings";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { KnowledgeEntry } from "@/lib/types";

const initialState: ActionState = {};

export function KnowledgeForm({ businessId }: { businessId: number }) {
  const [state, formAction, pending] = useActionState(createKnowledgeAction, initialState);
  return (
    <form action={formAction} className="space-y-4">
      <input type="hidden" name="businessId" value={businessId} />
      {state.error ? <Alert variant="error">{state.error}</Alert> : null}
      {state.ok && state.message ? <Alert variant="success">{state.message}</Alert> : null}
      <div className="space-y-2">
        <Label htmlFor="kb-question">Customer question</Label>
        <Input id="kb-question" name="question" placeholder="What are your opening hours?" required />
      </div>
      <div className="space-y-2">
        <Label htmlFor="kb-answer">Answer the bot should send</Label>
        <Textarea id="kb-answer" name="answer" rows={3} required placeholder="We are open Monday to Saturday, 9:00-18:00." />
      </div>
      <div className="space-y-2">
        <Label htmlFor="kb-keywords">Keywords (comma or newline separated)</Label>
        <Input id="kb-keywords" name="keywords" placeholder="hours, open, timing, closed" />
        <p className="text-xs text-muted-foreground">
          A confident keyword or question match is answered instantly without an LLM. Unmatched
          questions hand the thread to your team.
        </p>
      </div>
      <div className="flex justify-end">
        <Button type="submit" disabled={pending}>
          {pending ? "Saving…" : "Add to knowledge base"}
        </Button>
      </div>
    </form>
  );
}

function KnowledgeRow({ businessId, entry }: { businessId: number; entry: KnowledgeEntry }) {
  const [editing, setEditing] = React.useState(false);
  const [updateState, updateAction, updatePending] = useActionState(updateKnowledgeAction, initialState);
  const [deleteState, deleteAction, deletePending] = useActionState(deleteKnowledgeAction, initialState);
  const error = updateState.error ?? deleteState.error;

  if (editing) {
    return (
      <Card>
        <CardContent className="p-4">
          <form action={updateAction} className="space-y-3">
            <input type="hidden" name="businessId" value={businessId} />
            <input type="hidden" name="id" value={entry.id} />
            {error ? <Alert variant="error">{error}</Alert> : null}
            <div className="space-y-2">
              <Label htmlFor={`kb-q-${entry.id}`}>Question</Label>
              <Input id={`kb-q-${entry.id}`} name="question" defaultValue={entry.question} required />
            </div>
            <div className="space-y-2">
              <Label htmlFor={`kb-a-${entry.id}`}>Answer</Label>
              <Textarea id={`kb-a-${entry.id}`} name="answer" rows={3} defaultValue={entry.answer} required />
            </div>
            <div className="space-y-2">
              <Label htmlFor={`kb-k-${entry.id}`}>Keywords</Label>
              <Input id={`kb-k-${entry.id}`} name="keywords" defaultValue={entry.keywords.join(", ")} />
            </div>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" size="sm" onClick={() => setEditing(false)}>
                Cancel
              </Button>
              <Button type="submit" size="sm" disabled={updatePending}>
                {updatePending ? "Saving…" : "Save changes"}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardContent className="space-y-3 p-4">
        {error ? <Alert variant="error">{error}</Alert> : null}
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="font-medium">{entry.question}</p>
            <p className="mt-1 whitespace-pre-wrap text-sm text-muted-foreground">{entry.answer}</p>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <Button type="button" variant="outline" size="sm" onClick={() => setEditing(true)}>
              Edit
            </Button>
            <form action={deleteAction}>
              <input type="hidden" name="businessId" value={businessId} />
              <input type="hidden" name="id" value={entry.id} />
              <Button type="submit" variant="ghost" size="sm" disabled={deletePending}>
                {deletePending ? "Deleting…" : "Delete"}
              </Button>
            </form>
          </div>
        </div>
        {entry.keywords.length ? (
          <div className="flex flex-wrap gap-1">
            {entry.keywords.map((keyword) => (
              <Badge key={keyword} variant="outline">
                {keyword}
              </Badge>
            ))}
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}

export function KnowledgeList({
  businessId,
  entries,
}: {
  businessId: number;
  entries: KnowledgeEntry[];
}) {
  return (
    <div className="space-y-3">
      {entries.map((entry) => (
        <KnowledgeRow key={entry.id} businessId={businessId} entry={entry} />
      ))}
    </div>
  );
}
