import type { Metadata } from "next";

import { FlowForm, FlowList } from "@/components/flow-manager";
import { PageHeader } from "@/components/page-header";
import { Alert } from "@/components/ui/alert";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { apiGet } from "@/lib/api";
import { getPrimaryBusiness } from "@/lib/data";
import type { BotFlow } from "@/lib/types";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Flows",
};

export default async function FlowsPage() {
  const { business, reachable, error } = await getPrimaryBusiness();
  if (!business) {
    return (
      <>
        <PageHeader title="Flows" description="No-code keyword auto-replies and quick-reply menus." />
        <Alert variant={reachable ? "warning" : "error"} title={reachable ? "No business found" : "API unreachable"}>
          {reachable
            ? "Create a business through the admin API to build flows."
            : error ?? "Could not reach the API server."}
        </Alert>
      </>
    );
  }

  const result = await apiGet<BotFlow[]>(`/admin/businesses/${business.id}/flows`);
  const flows = result.ok && Array.isArray(result.data) ? result.data : [];
  const unsupported = !result.ok && result.notFound;

  return (
    <>
      <PageHeader
        title="Flows"
        description="Keyword-triggered auto-replies with tappable replies. Deterministic and instant: no LLM involved. Booking, cancel and reschedule messages still go to the booking bot."
      />

      {!result.ok && !unsupported ? (
        <Alert variant="error" title="Could not load flows" className="mb-5">
          {result.error}
        </Alert>
      ) : null}
      {unsupported ? (
        <Alert variant="warning" title="Flows need the latest API" className="mb-5">
          The booking bot server does not expose the flow endpoints yet. Deploy the current version
          of <span className="font-mono">wa-bot</span>.
        </Alert>
      ) : null}

      <Card className="mb-6">
        <CardHeader>
          <CardTitle>New flow</CardTitle>
          <CardDescription>
            Example: keyword &quot;first visit&quot; sends a welcome message and two quick replies.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <FlowForm businessId={business.id} />
        </CardContent>
      </Card>

      <section aria-labelledby="flows-heading">
        <h2 id="flows-heading" className="mb-3 text-base font-semibold">
          Your flows ({flows.length})
        </h2>
        {flows.length === 0 ? (
          <EmptyState
            title={result.ok ? "No flows yet" : "Flows unavailable"}
            description={
              result.ok
                ? "Create a keyword flow above to answer common requests automatically."
                : result.error
            }
          />
        ) : (
          <FlowList businessId={business.id} flows={flows} />
        )}
      </section>
    </>
  );
}
