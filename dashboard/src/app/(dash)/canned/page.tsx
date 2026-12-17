import type { Metadata } from "next";

import { CannedResponseManager } from "@/components/canned-response-manager";
import { PageHeader } from "@/components/page-header";
import { Alert } from "@/components/ui/alert";
import { Card, CardContent } from "@/components/ui/card";
import { getCannedResponses, getPrimaryBusiness } from "@/lib/data";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Canned replies",
};

export default async function CannedResponsesPage() {
  const { business, reachable, error } = await getPrimaryBusiness();

  if (!business) {
    return (
      <>
        <PageHeader
          title="Canned replies"
          description="Reusable answers your team can drop into any conversation."
        />
        <Alert variant={reachable ? "warning" : "error"} title={reachable ? "No business found" : "API unreachable"}>
          {reachable
            ? "Create a business through the admin API to manage canned replies."
            : error ?? "Could not reach the API server."}
        </Alert>
      </>
    );
  }

  const canned = await getCannedResponses(business.id);

  return (
    <>
      <PageHeader
        title="Canned replies"
        description="Reusable answers your team can drop into any conversation in one click."
      />
      {!canned.ok ? (
        <Alert variant="warning" title="Could not load canned replies" className="mb-5">
          {canned.error}
        </Alert>
      ) : null}
      <Card>
        <CardContent className="p-5">
          <CannedResponseManager businessId={business.id} items={canned.items} />
        </CardContent>
      </Card>
    </>
  );
}
