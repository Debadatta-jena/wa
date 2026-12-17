"use client";

import * as React from "react";
import { useActionState } from "react";

import { createTemplateAction } from "@/actions/templates";
import type { ActionState } from "@/actions/bookings";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

const initialState: ActionState = {};

export function TemplateStudioForm({ businessId }: { businessId: number }) {
  const [state, formAction, pending] = useActionState(createTemplateAction, initialState);

  return (
    <form action={formAction} className="space-y-4">
      <input type="hidden" name="businessId" value={businessId} />
      {state.error ? <Alert variant="error">{state.error}</Alert> : null}
      {state.ok && state.message ? <Alert variant="success">{state.message}</Alert> : null}

      <div className="grid gap-4 sm:grid-cols-3">
        <div className="space-y-2">
          <Label htmlFor="template-name">Template name</Label>
          <Input id="template-name" name="name" placeholder="winter_offer" required autoComplete="off" />
          <p className="text-xs text-muted-foreground">Lowercase letters, digits and underscores.</p>
        </div>
        <div className="space-y-2">
          <Label htmlFor="template-language">Language</Label>
          <Input id="template-language" name="language" defaultValue="en_US" autoComplete="off" />
        </div>
        <div className="space-y-2">
          <Label htmlFor="template-category">Category</Label>
          <select
            id="template-category"
            name="category"
            defaultValue="MARKETING"
            className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm"
          >
            <option value="MARKETING">Marketing</option>
            <option value="UTILITY">Utility</option>
            <option value="AUTHENTICATION">Authentication</option>
          </select>
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor="template-header">Header (optional, max 60 characters)</Label>
          <Input id="template-header" name="header" placeholder="Glow Studio" autoComplete="off" maxLength={60} />
        </div>
        <div className="space-y-2">
          <Label htmlFor="template-footer">Footer (optional, max 60 characters)</Label>
          <Input id="template-footer" name="footer" placeholder="Reply STOP to opt out" autoComplete="off" maxLength={60} />
        </div>
      </div>

      <div className="space-y-2">
        <Label htmlFor="template-body">Body</Label>
        <Textarea
          id="template-body"
          name="body"
          rows={4}
          required
          placeholder="Hi {{1}}, enjoy {{2}} off this weekend. Reply BOOK to reserve your slot."
        />
        <p className="text-xs text-muted-foreground">
          Use sequential variables {"{{1}}"}, {"{{2}}"}… (max 10). They are filled at send time from
          campaign parameters, including per-contact {"{{name}}"} values.
        </p>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor="template-examples">Example values for {"{{1}}"}, {"{{2}}"}… (one per line)</Label>
          <Textarea
            id="template-examples"
            name="examples"
            rows={3}
            placeholder={"Asha\n20% off"}
          />
          <p className="text-xs text-muted-foreground">
            Meta requires a sample for each variable when a template is submitted.
          </p>
        </div>
        <div className="space-y-2">
          <Label htmlFor="template-buttons">Buttons (optional, one per line)</Label>
          <Textarea
            id="template-buttons"
            name="buttons"
            rows={3}
            className="font-mono text-xs"
            placeholder={"QUICK_REPLY | Book now\nURL | Directions | https://maps.example.com\nPHONE_NUMBER | Call us | +919876543210"}
          />
          <p className="text-xs text-muted-foreground">
            Format: TYPE | label | target. Use only quick replies, or up to 2 URL buttons and 1
            phone button.
          </p>
        </div>
      </div>

      <div className="flex justify-end">
        <Button type="submit" disabled={pending}>
          {pending ? "Saving…" : "Save draft"}
        </Button>
      </div>
    </form>
  );
}
