"use client";

import * as React from "react";

import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/cn";

/**
 * The chat window is served by the dashboard itself, so the shareable URL is
 * whatever origin the staff member is already using (including behind Caddy).
 */
function useChatUrl(path: string): string {
  const [origin, setOrigin] = React.useState("");

  React.useEffect(() => {
    setOrigin(window.location.origin);
  }, []);

  return origin ? `${origin.replace(/\/+$/, "")}${path}` : path;
}

function useCopy(text: string) {
  const [copied, setCopied] = React.useState(false);

  React.useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      return;
    } catch {
      // Clipboard permissions are often denied in embedded browsers; fall back
      // to the selection-based copy path before giving up.
    }
    try {
      const area = document.createElement("textarea");
      area.value = text;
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

  return { copied, copy };
}

export function ChatLink({ path = "/chat", className }: { path?: string; className?: string }) {
  const url = useChatUrl(path);
  const { copied, copy } = useCopy(url);

  return (
    <div className={cn("space-y-3", className)}>
      <div className="space-y-2">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
          Shareable link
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
      <p className="text-xs text-muted-foreground">
        Opens the booking assistant in a WhatsApp-style window. No sign-in is required, so the link
        can be shared with customers or included in a proposal.
      </p>
    </div>
  );
}

/** Compact open/copy pair used on the overview banner. */
export function ChatLinkButtons({ path = "/chat" }: { path?: string }) {
  const url = useChatUrl(path);
  const { copied, copy } = useCopy(url);

  return (
    <div className="flex shrink-0 flex-wrap items-center gap-2">
      <a
        href={path}
        target="_blank"
        rel="noreferrer"
        className={buttonVariants({ size: "sm" })}
      >
        Open chat window
      </a>
      <Button type="button" variant="outline" size="sm" onClick={copy}>
        {copied ? "Copied" : "Copy link"}
      </Button>
    </div>
  );
}
