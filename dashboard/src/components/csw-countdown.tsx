"use client";

import * as React from "react";

function formatRemaining(ms: number): string {
  const totalMinutes = Math.max(0, Math.ceil(ms / 60000));
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours > 0) return `${hours}h ${minutes}m left`;
  return `${minutes}m left`;
}

/**
 * Live countdown to the end of Meta's 24-hour customer service window.
 * Renders a neutral placeholder on the server to avoid hydration mismatch.
 */
export function CswCountdown({ expiresAt }: { expiresAt: number | null | undefined }) {
  const [now, setNow] = React.useState<number | null>(null);

  React.useEffect(() => {
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 30000);
    return () => window.clearInterval(timer);
  }, []);

  if (!expiresAt) {
    return <span className="text-xs text-muted-foreground">24h window: no inbound message</span>;
  }
  if (now === null) {
    return <span className="text-xs tabular-nums text-muted-foreground">24h window</span>;
  }
  if (now >= expiresAt) {
    return <span className="text-xs font-medium text-muted-foreground">24h window closed</span>;
  }

  const remaining = expiresAt - now;
  const urgent = remaining < 2 * 60 * 60 * 1000;
  return (
    <span
      className={`text-xs tabular-nums ${
        urgent
          ? "font-medium text-amber-700 dark:text-amber-400"
          : "text-emerald-700 dark:text-emerald-400"
      }`}
    >
      24h window · {formatRemaining(remaining)}
    </span>
  );
}
