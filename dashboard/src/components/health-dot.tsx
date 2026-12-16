"use client";

import * as React from "react";

type Status = "checking" | "online" | "degraded" | "offline";

interface HealthResponse {
  ok?: boolean;
  reachable?: boolean;
}

const LABELS: Record<Status, string> = {
  checking: "Checking API…",
  online: "API online",
  degraded: "API degraded",
  offline: "API offline",
};

const DOT: Record<Status, string> = {
  checking: "bg-zinc-400",
  online: "bg-emerald-500",
  degraded: "bg-amber-500",
  offline: "bg-red-500",
};

export function HealthDot() {
  const [status, setStatus] = React.useState<Status>("checking");

  React.useEffect(() => {
    let cancelled = false;

    async function check() {
      try {
        const res = await fetch("/api/health", { cache: "no-store" });
        const body = (await res.json()) as HealthResponse;
        if (cancelled) return;
        if (body.reachable && body.ok) setStatus("online");
        else if (body.reachable) setStatus("degraded");
        else setStatus("offline");
      } catch {
        if (!cancelled) setStatus("offline");
      }
    }

    void check();
    const timer = setInterval(check, 15000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, []);

  return (
    <span
      className="inline-flex items-center gap-1.5 rounded-full border px-2 py-1 text-[11px] font-medium text-muted-foreground"
      title={LABELS[status]}
      aria-live="polite"
    >
      <span className={`h-2 w-2 rounded-full ${DOT[status]}`} aria-hidden />
      <span className="hidden lg:inline">{LABELS[status]}</span>
      <span className="sr-only">{LABELS[status]}</span>
    </span>
  );
}
