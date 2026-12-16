"use client";

import { useEffect } from "react";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";

export default function DashboardError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("[dashboard] render error", error);
  }, [error]);

  return (
    <div className="space-y-4">
      <Alert variant="error" title="Something went wrong">
        <p>This page could not be rendered. The API may be unreachable or returned unexpected data.</p>
        {error.message ? <p className="text-xs opacity-80">{error.message}</p> : null}
      </Alert>
      <Button onClick={reset}>Try again</Button>
    </div>
  );
}
