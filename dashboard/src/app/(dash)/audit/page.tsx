import type { Metadata } from "next";

import { PageHeader } from "@/components/page-header";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { apiGet } from "@/lib/api";
import { getPrimaryBusiness } from "@/lib/data";
import { formatDateTime } from "@/lib/format";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Audit log",
};

interface AuditEntry {
  id: number;
  actor_type: string;
  actor_id?: number | null;
  action: string;
  entity?: string | null;
  entity_id?: string | null;
  detail?: string | null;
  ip?: string | null;
  ts: number;
}

export default async function AuditPage() {
  const { business, reachable, error } = await getPrimaryBusiness();

  if (!business) {
    return (
      <>
        <PageHeader title="Audit log" description="Who changed what." />
        <Alert variant={reachable ? "warning" : "error"} title={reachable ? "No business found" : "API unreachable"}>
          {reachable ? "Create a business first." : error ?? "Could not reach the API server."}
        </Alert>
      </>
    );
  }

  if (business.role !== "owner") {
    return (
      <>
        <PageHeader title="Audit log" description="Who changed what." />
        <Alert variant="warning" title="Owner access required">
          Only an owner can read the audit log.
        </Alert>
      </>
    );
  }

  const result = await apiGet<AuditEntry[]>(`/admin/businesses/${business.id}/audit?limit=200`);
  if (!result.ok) {
    return (
      <>
        <PageHeader title="Audit log" description="Who changed what." />
        <Alert variant="error" title="Audit log unavailable">
          {result.error}
        </Alert>
      </>
    );
  }

  const entries = Array.isArray(result.data) ? result.data : [];

  return (
    <>
      <PageHeader title="Audit log" description="Sign-ins that changed data, bookings, staff and billing events." />
      <Card>
        <CardContent className="p-0">
          {entries.length === 0 ? (
            <EmptyState className="m-4" title="Nothing logged yet" description="Actions appear here as they happen." />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>When</TableHead>
                  <TableHead>Action</TableHead>
                  <TableHead>Actor</TableHead>
                  <TableHead>Entity</TableHead>
                  <TableHead>IP</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {entries.map((entry) => (
                  <TableRow key={entry.id}>
                    <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
                      {formatDateTime(entry.ts)}
                    </TableCell>
                    <TableCell className="font-medium">{entry.action}</TableCell>
                    <TableCell>
                      <Badge variant="secondary">
                        {entry.actor_type}
                        {entry.actor_id ? ` #${entry.actor_id}` : ""}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-xs">
                      {entry.entity ? `${entry.entity}${entry.entity_id ? ` #${entry.entity_id}` : ""}` : "—"}
                    </TableCell>
                    <TableCell className="font-mono text-xs text-muted-foreground">{entry.ip ?? "—"}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </>
  );
}
