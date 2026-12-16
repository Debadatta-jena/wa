"use client";

import * as React from "react";

import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

/**
 * The API is normally published on the same origin as the dashboard (Caddy
 * routes /calendar to the app container), so defaulting to `window.location`
 * gives a browser-reachable URL even in Docker where API_URL is internal.
 */
export function CalendarFeed({ path, baseUrl }: { path: string; baseUrl?: string }) {
  const [origin, setOrigin] = React.useState(baseUrl ?? "");

  React.useEffect(() => {
    if (!baseUrl) setOrigin(window.location.origin);
  }, [baseUrl]);

  const url = origin ? `${origin.replace(/\/+$/, "")}${path}` : path;
  const [copied, setCopied] = React.useState(false);

  React.useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      return;
    } catch {
      // Fall through to selection-based copying when permissions are denied.
    }
    try {
      const area = document.createElement("textarea");
      area.value = url;
      area.setAttribute("readonly", "");
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.appendChild(area);
      area.select();
      const copied = document.execCommand("copy");
      area.remove();
      setCopied(copied);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className="space-y-3">
      <div className="space-y-2">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
          Feed URL
        </p>
        <div className="flex flex-col gap-2 sm:flex-row">
          <Input
            readOnly
            value={url}
            onFocus={(event) => event.currentTarget.select()}
            className="font-mono text-xs"
          />
          <Button type="button" variant="outline" size="sm" onClick={copy} className="shrink-0">
            {copied ? "Copied" : "Copy"}
          </Button>
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        <a href={url} className={buttonVariants({ variant: "outline", size: "sm" })}>
          Download .ics
        </a>
        <a
          href="https://calendar.google.com/calendar/u/0/r/settings/addbyurl"
          target="_blank"
          rel="noreferrer"
          className={buttonVariants({ variant: "ghost", size: "sm" })}
        >
          Add to Google Calendar
        </a>
      </div>
      <p className="text-xs text-muted-foreground">
        The URL carries a signed token scoped to this business. Keep it private and rotate{" "}
        <code>APP_SECRET</code> to invalidate every existing feed link.
      </p>
    </div>
  );
}
