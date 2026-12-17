import type { Metadata } from "next";

import { OpsShell } from "@/components/ops/ops-shell";
import { requireOpsSession } from "@/lib/ops-auth";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Platform console",
};

export default async function OpsConsoleLayout({ children }: { children: React.ReactNode }) {
  const session = await requireOpsSession();
  return <OpsShell email={session.user.email}>{children}</OpsShell>;
}
