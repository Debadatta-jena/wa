import type { Metadata } from "next";

import { ChannelManager } from "@/components/channel-form";
import { PageHeader } from "@/components/page-header";
import { Alert } from "@/components/ui/alert";
import { apiGet } from "@/lib/api";
import { businessTimezone, getPrimaryBusiness } from "@/lib/data";
import type { ChannelStatus } from "@/lib/types";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "WhatsApp channel",
};

export default async function ChannelsPage() {
  const { business, reachable, error } = await getPrimaryBusiness();

  if (!business) {
    return (
      <>
        <PageHeader
          title="WhatsApp channel"
          description="Connect this business's own Meta WhatsApp Cloud API credentials."
        />
        <Alert
          variant={reachable ? "warning" : "error"}
          title={reachable ? "No business found" : "API unreachable"}
        >
          {reachable
            ? "Create a business first to connect a WhatsApp channel."
            : error ?? "Could not reach the API server."}
        </Alert>
      </>
    );
  }

  if (business.role !== "owner") {
    return (
      <>
        <PageHeader
          title="WhatsApp channel"
          description="Connect this business's own Meta WhatsApp Cloud API credentials."
        />
        <Alert variant="warning" title="Owner access required">
          Only a business owner can view or change WhatsApp channel credentials.
        </Alert>
      </>
    );
  }

  const result = await apiGet<ChannelStatus>(`/admin/businesses/${business.id}/channel`);
  if (!result.ok) {
    return (
      <>
        <PageHeader
          title="WhatsApp channel"
          description="Connect this business's own Meta WhatsApp Cloud API credentials."
        />
        <Alert variant="error" title="Channel status unavailable">
          {result.error}
        </Alert>
      </>
    );
  }

  return (
    <>
      <PageHeader
        title="WhatsApp channel"
        description="Connect this business's own Meta app so customers message your WhatsApp number and the bot replies with your credentials."
      />
      <Alert variant="info" className="mb-5">
        You need a Meta app with the WhatsApp product enabled, a phone number registered to
        WhatsApp Cloud API, and a permanent System User access token with{" "}
        <code>whatsapp_business_messaging</code> and <code>whatsapp_business_management</code>{" "}
        permissions.
      </Alert>
      <ChannelManager
        businessId={business.id}
        channel={result.data}
        timezone={businessTimezone(business)}
      />
    </>
  );
}
