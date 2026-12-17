import type { Metadata } from "next";

import { TenantTable } from "@/components/ops/tenant-table";
import { PageHeader } from "@/components/page-header";
import { Alert } from "@/components/ui/alert";
import { getPlatformOverview } from "@/lib/platform";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Tenants",
};

export default async function OpsTenantsPage() {
  const result = await getPlatformOverview();

  return (
    <>
      <PageHeader
        title="Tenants"
        description="Every client business. Open one to see its activity, message usage, billing and team."
      />
      {!result.ok ? (
        <Alert variant="error" title="Could not load tenants">
          {result.error}
        </Alert>
      ) : (
        <TenantTable businesses={result.data.businesses} />
      )}
    </>
  );
}
