"use client";

import * as React from "react";
import { useActionState } from "react";

import { createBroadcastAction } from "@/actions/broadcasts";
import type { ActionState } from "@/actions/bookings";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { MessageTemplate, SegmentSummary, TagSummary } from "@/lib/types";

interface BroadcastFormProps {
  businessId: number;
  audienceTotal: number;
  tags: TagSummary[];
  segments: SegmentSummary[];
  templates?: MessageTemplate[];
}

const initialState: ActionState = {};

type AudienceMode = "audience" | "tags" | "phones" | "segment";

export function BroadcastForm({
  businessId,
  audienceTotal,
  tags,
  segments,
  templates = [],
}: BroadcastFormProps) {
  const [state, formAction, pending] = useActionState(createBroadcastAction, initialState);
  const [mode, setMode] = React.useState<AudienceMode>("audience");
  const approved = templates.filter((template) => template.status === "approved");
  const [templateName, setTemplateName] = React.useState("");
  const selectedTemplate = approved.find((template) => template.name === templateName);

  return (
    <form action={formAction} className="space-y-4">
      <input type="hidden" name="businessId" value={businessId} />

      {state.error ? <Alert variant="error">{state.error}</Alert> : null}
      {state.ok && state.message ? <Alert variant="success">{state.message}</Alert> : null}

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor="templateName">Approved template name</Label>
          <Input
            id="templateName"
            name="templateName"
            placeholder="diwali_offer"
            required
            autoComplete="off"
            list={approved.length ? "approved-templates" : undefined}
            value={templateName}
            onChange={(event) => setTemplateName(event.target.value)}
          />
          {approved.length ? (
            <>
              <datalist id="approved-templates">
                {approved.map((template) => (
                  <option key={template.id} value={template.name}>
                    {template.language} · {template.category}
                  </option>
                ))}
              </datalist>
              <p className="text-xs text-muted-foreground">
                Approved templates: {approved.map((template) => template.name).join(", ")}
              </p>
            </>
          ) : null}
          {selectedTemplate ? (
            <p className="rounded-md border bg-muted/40 p-2 text-xs text-muted-foreground">
              {selectedTemplate.body_text}
            </p>
          ) : null}
        </div>
        <div className="space-y-2">
          <Label htmlFor="templateLanguage">Template language</Label>
          <Input
            id="templateLanguage"
            name="templateLanguage"
            placeholder="en_US"
            defaultValue="en_US"
            autoComplete="off"
          />
        </div>
      </div>

      <div className="space-y-2">
        <Label htmlFor="name">Campaign name (optional)</Label>
        <Input id="name" name="name" placeholder="Diwali 2026" autoComplete="off" maxLength={120} />
      </div>

      <div className="space-y-2">
        <Label htmlFor="templateParams">Template variables, one per line</Label>
        <Textarea
          id="templateParams"
          name="templateParams"
          rows={3}
          placeholder={"Glow Studio\n20% off until Sunday"}
        />
        <p className="text-xs text-muted-foreground">
          Filled into {"{{1}}"}, {"{{2}}"}… in order. Use {"{{name}}"}, {"{{phone}}"} or an
          imported CSV column such as {"{{city}}"} to personalise each message. Leave empty if the
          template has no variables.
        </p>
      </div>

      <div className="space-y-2">
        <Label htmlFor="scheduledAt">Schedule send (optional)</Label>
        <Input id="scheduledAt" name="scheduledAt" type="datetime-local" className="max-w-xs" />
        <p className="text-xs text-muted-foreground">
          Leave empty to send now. Scheduled campaigns can still be cancelled before they start.
        </p>
      </div>

      <fieldset className="space-y-3">
        <legend className="text-sm font-medium">Audience</legend>
        <label className="flex items-start gap-2 text-sm">
          <input
            type="radio"
            name="audienceMode"
            value="audience"
            checked={mode === "audience"}
            onChange={() => setMode("audience")}
            className="mt-1"
          />
          <span>
            All reachable contacts
            <span className="block text-xs text-muted-foreground">
              {audienceTotal} opted-in contact{audienceTotal === 1 ? "" : "s"} who have messaged the
              business.
            </span>
          </span>
        </label>
        <label className="flex items-start gap-2 text-sm">
          <input
            type="radio"
            name="audienceMode"
            value="tags"
            checked={mode === "tags"}
            onChange={() => setMode("tags")}
            disabled={!tags.length}
            className="mt-1"
          />
          <span className={tags.length ? undefined : "text-muted-foreground"}>
            Contacts with a tag
            <span className="block text-xs text-muted-foreground">
              {tags.length
                ? "Only opted-in tagged contacts are messaged. Selecting several tags matches any of them."
                : "Tag a contact on the Contacts page first."}
            </span>
          </span>
        </label>
        <label className="flex items-start gap-2 text-sm">
          <input
            type="radio"
            name="audienceMode"
            value="segment"
            checked={mode === "segment"}
            onChange={() => setMode("segment")}
            disabled={!segments.length}
            className="mt-1"
          />
          <span className={segments.length ? undefined : "text-muted-foreground"}>
            Smart segment
            <span className="block text-xs text-muted-foreground">
              {segments.length
                ? "An audience computed from this business's booking data (lapsed, new, top spenders...)."
                : "Segments need the latest booking bot server."}
            </span>
          </span>
        </label>
        <label className="flex items-start gap-2 text-sm">
          <input
            type="radio"
            name="audienceMode"
            value="phones"
            checked={mode === "phones"}
            onChange={() => setMode("phones")}
            className="mt-1"
          />
          <span>
            Specific numbers
            <span className="block text-xs text-muted-foreground">
              Opted-out contacts and unknown numbers are dropped automatically.
            </span>
          </span>
        </label>
      </fieldset>

      {mode === "segment" ? (
        <div className="space-y-2">
          <Label htmlFor="segment">SEGMENT</Label>
          <select
            id="segment"
            name="segment"
            className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm"
          >
            {segments.map((segment) => (
              <option key={segment.key} value={segment.key}>
                {segment.label} - {segment.count} contact{segment.count === 1 ? "" : "s"}
              </option>
            ))}
          </select>
          <p className="text-xs text-muted-foreground">
            Only opted-in contacts who have messaged the business are included.
          </p>
        </div>
      ) : null}

      {mode === "tags" ? (
        <div className="space-y-2">
          <Label>TAGS</Label>
          <div className="grid gap-2 rounded-md border p-3 sm:grid-cols-2">
            {tags.map((entry) => (
              <label key={entry.tag} className="flex items-center gap-2 text-sm">
                <input type="checkbox" name="tags" value={entry.tag} className="h-4 w-4" />
                <span className="font-medium">{entry.tag}</span>
                <span className="text-xs text-muted-foreground">
                  {entry.reachable} reachable
                </span>
              </label>
            ))}
          </div>
        </div>
      ) : null}

      {mode === "phones" ? (
        <div className="space-y-2">
          <Label htmlFor="phones">Phone numbers</Label>
          <Textarea
            id="phones"
            name="phones"
            rows={4}
            placeholder={"919876543210\n919812345678"}
          />
          <p className="text-xs text-muted-foreground">
            One per line or comma-separated, with country code.
          </p>
        </div>
      ) : null}

      <Alert variant="warning">
        Templates are approved by Meta. Sends outside the 24-hour window must use an approved
        template, and every recipient can stop messages by replying STOP.
      </Alert>

      <div className="flex justify-end">
        <Button type="submit" disabled={pending}>
          {pending ? "Queueing…" : "Queue campaign"}
        </Button>
      </div>
    </form>
  );
}
