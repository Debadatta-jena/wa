"use client";

import * as React from "react";
import { useActionState } from "react";

import { importContactsAction } from "@/actions/contacts";
import type { ActionState } from "@/actions/bookings";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

const initialState: ActionState = {};

export function ContactImportForm({ businessId }: { businessId: number }) {
  const [state, formAction, pending] = useActionState(importContactsAction, initialState);
  const [csv, setCsv] = React.useState("");

  async function onFile(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    if (file.size > 2_000_000) {
      setCsv("");
      return;
    }
    setCsv(await file.text());
  }

  return (
    <form action={formAction} className="space-y-3">
      <input type="hidden" name="businessId" value={businessId} />
      {state.error ? <Alert variant="error">{state.error}</Alert> : null}
      {state.ok && state.message ? <Alert variant="success">{state.message}</Alert> : null}
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor="contact-csv-file">Upload a CSV file</Label>
          <input
            id="contact-csv-file"
            type="file"
            accept=".csv,text/csv,text/plain"
            onChange={onFile}
            className="block w-full text-sm text-muted-foreground file:mr-3 file:rounded-md file:border file:border-input file:bg-transparent file:px-3 file:py-1.5 file:text-sm file:font-medium file:text-foreground"
          />
          <p className="text-xs text-muted-foreground">
            Header row required with a <span className="font-mono">phone</span> column. Optional:
            name, tags (separated by ;), opt_in, and any custom columns.
          </p>
        </div>
        <div className="space-y-2">
          <Label htmlFor="contact-csv">Or paste CSV rows</Label>
          <Textarea
            id="contact-csv"
            name="csv"
            rows={5}
            value={csv}
            onChange={(event) => setCsv(event.target.value)}
            placeholder={"phone,name,tags,opt_in,city\n919876543210,Asha,vip;repeat,yes,Pune"}
            className="font-mono text-xs"
          />
        </div>
      </div>
      <div className="flex justify-end">
        <Button type="submit" disabled={pending || !csv.trim()}>
          {pending ? "Importing…" : "Import contacts"}
        </Button>
      </div>
    </form>
  );
}
