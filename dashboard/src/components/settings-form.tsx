"use client";

import * as React from "react";
import { useActionState } from "react";

import { updateBusinessAction, type SettingsState } from "@/actions/settings";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { WEEKDAY_LABELS, parseDays } from "@/lib/format";
import type { Business, Service } from "@/lib/types";

interface ServiceRow {
  key: number;
  name: string;
  minutes: string;
  price: string;
  aliases: string;
}

interface SettingsFormProps {
  business: Business;
  services: Service[];
}

const initialState: SettingsState = {};

let nextKey = 1000;

export function SettingsForm({ business, services }: SettingsFormProps) {
  const [state, formAction, pending] = useActionState(updateBusinessAction, initialState);
  const [rows, setRows] = React.useState<ServiceRow[]>(() =>
    services.length
      ? services.map((service, index) => ({
          key: index + 1,
          name: service.name,
          minutes: String(service.minutes),
          price:
            typeof service.price_cents === "number" && Number.isFinite(service.price_cents)
              ? (service.price_cents / 100).toFixed(2)
              : "",
          aliases: (service.aliases ?? []).join(", "),
        }))
      : [{ key: 1, name: "", minutes: "30", price: "", aliases: "" }],
  );

  const selectedDays = React.useMemo(() => new Set(parseDays(business.days)), [business.days]);

  function addRow() {
    nextKey += 1;
    setRows((current) => [...current, { key: nextKey, name: "", minutes: "30", price: "", aliases: "" }]);
  }

  function removeRow(key: number) {
    setRows((current) => (current.length <= 1 ? current : current.filter((row) => row.key !== key)));
  }

  return (
    <form action={formAction} className="space-y-6">
      <input type="hidden" name="businessId" value={business.id} />

      {state.error ? (
        <Alert variant="error" title="Could not save settings">
          <p>{state.error}</p>
          {state.details && state.details.length ? (
            <ul className="list-disc pl-4">
              {state.details.map((detail) => (
                <li key={detail}>{detail}</li>
              ))}
            </ul>
          ) : null}
        </Alert>
      ) : null}
      {state.ok ? <Alert variant="success">{state.message ?? "Saved."}</Alert> : null}

      <section className="space-y-4 rounded-lg border bg-card p-5">
        <div>
          <h2 className="text-base font-semibold">Business profile</h2>
          <p className="text-sm text-muted-foreground">Shown to the bot and in the dashboard header.</p>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor="name">Business name</Label>
            <Input
              id="name"
              name="name"
              defaultValue={business.name}
              required
              maxLength={120}
              autoComplete="organization"
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="currency">Currency</Label>
            <Input
              id="currency"
              name="currency"
              defaultValue={business.currency ?? "USD"}
              placeholder="USD"
              maxLength={3}
              pattern="[A-Za-z]{3}"
              autoComplete="off"
              aria-describedby="currency-help"
            />
            <p id="currency-help" className="text-xs text-muted-foreground">
              3-letter ISO code used for revenue totals.
            </p>
          </div>
          <div className="space-y-2">
            <Label htmlFor="timezone">Timezone</Label>
            <Input
              id="timezone"
              name="timezone"
              defaultValue={business.timezone ?? ""}
              placeholder="Asia/Kolkata"
              list="timezone-options"
              autoComplete="off"
              aria-describedby="timezone-help"
            />
            <datalist id="timezone-options">
              {["Asia/Kolkata", "Asia/Dubai", "Europe/London", "Europe/Berlin", "America/New_York", "America/Los_Angeles", "Australia/Sydney", "UTC"].map(
                (zone) => (
                  <option key={zone} value={zone} />
                ),
              )}
            </datalist>
            <p id="timezone-help" className="text-xs text-muted-foreground">
              IANA zone (e.g. <code>Asia/Kolkata</code>). Leave blank to use the server timezone.
            </p>
          </div>
          <div className="space-y-2">
            <Label htmlFor="model">Bot model (optional)</Label>
            <Input
              id="model"
              name="model"
              defaultValue={business.model ?? ""}
              placeholder="e.g. llama3.2:3b"
              autoComplete="off"
            />
          </div>
        </div>

        <div className="space-y-2">
          <Label htmlFor="info">Business info</Label>
          <Textarea
            id="info"
            name="info"
            defaultValue={business.info ?? ""}
            rows={5}
            maxLength={5000}
            placeholder="Opening hours, address, pricing, policies…"
            aria-describedby="info-help"
          />
          <p id="info-help" className="text-xs text-muted-foreground">
            Used as context by the bot. Up to 5000 characters.
          </p>
        </div>
      </section>

      <section className="space-y-4 rounded-lg border bg-card p-5">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold">Services</h2>
            <p className="text-sm text-muted-foreground">
              Name, duration in minutes, price (optional), and comma-separated aliases.
            </p>
          </div>
          <Button type="button" variant="outline" size="sm" onClick={addRow}>
            Add service
          </Button>
        </div>

        <div className="space-y-3">
          {rows.map((row, index) => (
            <div
              key={row.key}
              className="grid gap-3 rounded-md border bg-background/60 p-3 sm:grid-cols-[minmax(0,2fr)_6rem_7rem_minmax(0,2fr)_auto] sm:items-end"
            >
              <div className="space-y-1.5">
                <Label htmlFor={`service-name-${row.key}`}>Name</Label>
                <Input
                  id={`service-name-${row.key}`}
                  name="service_name"
                  defaultValue={row.name}
                  placeholder="Haircut"
                  maxLength={80}
                  aria-label={`Service ${index + 1} name`}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor={`service-minutes-${row.key}`}>Minutes</Label>
                <Input
                  id={`service-minutes-${row.key}`}
                  name="service_minutes"
                  type="number"
                  inputMode="numeric"
                  min={5}
                  max={480}
                  step={5}
                  defaultValue={row.minutes}
                  aria-label={`Service ${index + 1} minutes`}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor={`service-price-${row.key}`}>Price</Label>
                <Input
                  id={`service-price-${row.key}`}
                  name="service_price"
                  type="number"
                  inputMode="decimal"
                  min={0}
                  step="0.01"
                  defaultValue={row.price}
                  placeholder="25.00"
                  aria-label={`Service ${index + 1} price`}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor={`service-aliases-${row.key}`}>Aliases (optional)</Label>
                <Input
                  id={`service-aliases-${row.key}`}
                  name="service_aliases"
                  defaultValue={row.aliases}
                  placeholder="trim, fade"
                  aria-label={`Service ${index + 1} aliases`}
                />
              </div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => removeRow(row.key)}
                disabled={rows.length <= 1}
                aria-label={`Remove service ${index + 1}`}
                className="justify-self-start text-red-700 hover:text-red-800 dark:text-red-400 sm:justify-self-end"
              >
                Remove
              </Button>
            </div>
          ))}
        </div>
      </section>

      <section className="space-y-4 rounded-lg border bg-card p-5">
        <div>
          <h2 className="text-base font-semibold">Availability</h2>
          <p className="text-sm text-muted-foreground">Used when the bot offers time slots.</p>
        </div>

        <div className="grid gap-4 sm:grid-cols-3">
          <div className="space-y-2">
            <Label htmlFor="open_hour">Opening hour</Label>
            <Input
              id="open_hour"
              name="open_hour"
              type="number"
              inputMode="numeric"
              min={0}
              max={23}
              required
              defaultValue={business.open_hour}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="close_hour">Closing hour</Label>
            <Input
              id="close_hour"
              name="close_hour"
              type="number"
              inputMode="numeric"
              min={1}
              max={24}
              required
              defaultValue={business.close_hour}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="slot_minutes">Slot length (minutes)</Label>
            <Input
              id="slot_minutes"
              name="slot_minutes"
              type="number"
              inputMode="numeric"
              min={5}
              max={240}
              step={5}
              required
              defaultValue={business.slot_minutes}
            />
          </div>
        </div>

        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">Open days</legend>
          <div className="flex flex-wrap gap-2">
            {WEEKDAY_LABELS.map((label, value) => (
              <label
                key={label}
                className="flex cursor-pointer items-center gap-2 rounded-md border bg-background px-3 py-2 text-sm has-[:checked]:border-foreground has-[:checked]:bg-muted"
              >
                <input
                  type="checkbox"
                  name="days"
                  value={value}
                  defaultChecked={selectedDays.has(value)}
                  className="h-4 w-4 rounded border-input accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                />
                <span>{label}</span>
              </label>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">0 = Sunday … 6 = Saturday. Pick at least one day.</p>
        </fieldset>
      </section>

      <section className="space-y-4 rounded-lg border bg-card p-5">
        <div>
          <h2 className="text-base font-semibold">Reminders</h2>
          <p className="text-sm text-muted-foreground">
            WhatsApp template used for appointment reminders. Leave blank to disable templates.
          </p>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor="reminder_template_name">Template name</Label>
            <Input
              id="reminder_template_name"
              name="reminder_template_name"
              defaultValue={business.reminder_template_name ?? ""}
              placeholder="appointment_reminder"
              pattern="[A-Za-z0-9_]*"
              aria-describedby="template-name-help"
            />
            <p id="template-name-help" className="text-xs text-muted-foreground">
              Letters, digits and underscores only.
            </p>
          </div>
          <div className="space-y-2">
            <Label htmlFor="reminder_template_lang">Template language</Label>
            <Input
              id="reminder_template_lang"
              name="reminder_template_lang"
              defaultValue={business.reminder_template_lang ?? "en_US"}
              placeholder="en_US"
              pattern="[a-z]{2,3}(_[A-Z]{2})?"
              aria-describedby="template-lang-help"
            />
            <p id="template-lang-help" className="text-xs text-muted-foreground">
              e.g. <code>en</code> or <code>en_US</code>.
            </p>
          </div>
        </div>
      </section>

      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button type="submit" disabled={pending}>
          {pending ? "Saving…" : "Save changes"}
        </Button>
      </div>
    </form>
  );
}
