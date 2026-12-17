"use client";

import { useActionState } from "react";

import { createFlowAction, deleteFlowAction, toggleFlowAction } from "@/actions/assistant";
import type { ActionState } from "@/actions/bookings";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { BotFlow } from "@/lib/types";

const initialState: ActionState = {};

export function FlowForm({ businessId }: { businessId: number }) {
  const [state, formAction, pending] = useActionState(createFlowAction, initialState);
  return (
    <form action={formAction} className="space-y-4">
      <input type="hidden" name="businessId" value={businessId} />
      {state.error ? <Alert variant="error">{state.error}</Alert> : null}
      {state.ok && state.message ? <Alert variant="success">{state.message}</Alert> : null}
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor="flow-name">Flow name</Label>
          <Input id="flow-name" name="name" placeholder="First visit" required />
        </div>
        <div className="space-y-2">
          <Label htmlFor="flow-keywords">Trigger keywords (comma separated)</Label>
          <Input id="flow-keywords" name="keywords" placeholder="first visit, new customer" required />
          <p className="text-xs text-muted-foreground">
            A message triggers the flow when it contains every word of a keyword. Booking, cancel
            and reschedule requests always go to the booking bot.
          </p>
        </div>
      </div>
      <div className="space-y-2">
        <Label htmlFor="flow-steps">Messages (separate multiple steps with a blank line)</Label>
        <Textarea
          id="flow-steps"
          name="steps"
          rows={4}
          required
          placeholder={"Welcome to Glow Studio!\n\nArrive 5 minutes early and tell reception your name."}
        />
      </div>
      <div className="space-y-2">
        <Label htmlFor="flow-buttons">Quick-reply buttons on the last message (optional, comma separated, max 3)</Label>
        <Input id="flow-buttons" name="buttons" placeholder="Book now, Opening hours" />
        <p className="text-xs text-muted-foreground">
          Button titles are sent back as text, so you can chain flows by using another flow&apos;s
          keyword as the button label.
        </p>
      </div>
      <div className="flex justify-end">
        <Button type="submit" disabled={pending}>
          {pending ? "Saving…" : "Create flow"}
        </Button>
      </div>
    </form>
  );
}

export function FlowRowActions({ businessId, flow }: { businessId: number; flow: BotFlow }) {
  const [toggleState, toggleAction, togglePending] = useActionState(toggleFlowAction, initialState);
  const [deleteState, deleteAction, deletePending] = useActionState(deleteFlowAction, initialState);
  const error = toggleState.error ?? deleteState.error;
  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      {error ? <span className="text-xs text-red-600 dark:text-red-400">{error}</span> : null}
      <form action={toggleAction}>
        <input type="hidden" name="businessId" value={businessId} />
        <input type="hidden" name="id" value={flow.id} />
        <input type="hidden" name="active" value={flow.active ? "0" : "1"} />
        <Button type="submit" variant="outline" size="sm" disabled={togglePending}>
          {flow.active ? "Pause" : "Enable"}
        </Button>
      </form>
      <form action={deleteAction}>
        <input type="hidden" name="businessId" value={businessId} />
        <input type="hidden" name="id" value={flow.id} />
        <Button type="submit" variant="ghost" size="sm" disabled={deletePending}>
          {deletePending ? "Deleting…" : "Delete"}
        </Button>
      </form>
    </div>
  );
}

export function FlowList({
  businessId,
  flows,
}: {
  businessId: number;
  flows: BotFlow[];
}) {
  return (
    <div className="space-y-4">
      {flows.map((flow) => (
        <Card key={flow.id}>
          <CardContent className="space-y-3 p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="flex flex-wrap items-center gap-2 font-medium">
                  {flow.name}
                  <Badge variant={flow.active ? "success" : "outline"}>
                    {flow.active ? "active" : "paused"}
                  </Badge>
                </p>
                <div className="mt-1 flex flex-wrap gap-1">
                  {flow.keywords.map((keyword) => (
                    <Badge key={keyword} variant="outline">
                      {keyword}
                    </Badge>
                  ))}
                </div>
              </div>
              <FlowRowActions businessId={businessId} flow={flow} />
            </div>
            <ol className="space-y-2">
              {flow.steps.map((step, index) => (
                <li key={index} className="rounded-md border bg-muted/40 p-3 text-sm">
                  <p className="whitespace-pre-wrap">{step.body}</p>
                  {Array.isArray(step.buttons) && step.buttons.length ? (
                    <div className="mt-2 flex flex-wrap gap-2">
                      {step.buttons.map((button) => (
                        <span
                          key={button}
                          className="rounded-full border bg-background px-3 py-1 text-xs font-medium"
                        >
                          {button}
                        </span>
                      ))}
                    </div>
                  ) : null}
                </li>
              ))}
            </ol>
          </CardContent>
        </Card>
      ))}
    </div>
  );
}
