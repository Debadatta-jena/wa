import type { Metadata } from "next";

import { KnowledgeForm, KnowledgeList } from "@/components/knowledge-manager";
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
import type { KnowledgeEntry } from "@/lib/types";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Knowledge base",
};

export default async function KnowledgePage() {
  const { business, reachable, error } = await getPrimaryBusiness();
  if (!business) {
    return (
      <>
        <PageHeader title="Knowledge base" description="Curated answers the bot can send without an LLM." />
        <Alert variant={reachable ? "warning" : "error"} title={reachable ? "No business found" : "API unreachable"}>
          {reachable
            ? "Create a business through the admin API to manage the knowledge base."
            : error ?? "Could not reach the API server."}
        </Alert>
      </>
    );
  }

  const result = await apiGet<KnowledgeEntry[]>(`/admin/businesses/${business.id}/knowledge`);
  const entries = result.ok && Array.isArray(result.data) ? result.data : [];
  const unsupported = !result.ok && result.notFound;

  return (
    <>
      <PageHeader
        title="Knowledge base"
        description="The bot checks these entries before calling the LLM. Confident matches are answered instantly; low-confidence questions are handed to your team inbox with an internal note."
      />

      {!result.ok && !unsupported ? (
        <Alert variant="error" title="Could not load knowledge entries" className="mb-5">
          {result.error}
        </Alert>
      ) : null}
      {unsupported ? (
        <Alert variant="warning" title="Knowledge base needs the latest API" className="mb-5">
          The booking bot server does not expose the knowledge endpoints yet. Deploy the current
          version of <span className="font-mono">wa-bot</span>.
        </Alert>
      ) : null}

      <Card className="mb-6">
        <CardHeader>
          <CardTitle>Add an answer</CardTitle>
          <CardDescription>
            Keep answers short and factual - prices, hours, policies and directions work best.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <KnowledgeForm businessId={business.id} />
        </CardContent>
      </Card>

      <section aria-labelledby="kb-heading">
        <h2 id="kb-heading" className="mb-3 text-base font-semibold">
          Saved answers ({entries.length})
        </h2>
        {entries.length === 0 ? (
          <EmptyState
            title={result.ok ? "No knowledge entries yet" : "Knowledge base unavailable"}
            description={
              result.ok
                ? "Add your most common customer questions above so the bot can answer them confidently."
                : result.error
            }
          />
        ) : (
          <KnowledgeList businessId={business.id} entries={entries} />
        )}
      </section>
    </>
  );
}
