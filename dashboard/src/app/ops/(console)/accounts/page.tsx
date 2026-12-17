import type { Metadata } from "next";

import { PageHeader } from "@/components/page-header";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatDateTime, relativeTime } from "@/lib/format";
import { getPlatformAccounts } from "@/lib/platform";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Accounts",
};

export default async function OpsAccountsPage() {
  const result = await getPlatformAccounts();

  return (
    <>
      <PageHeader
        title="Accounts"
        description="Every login on the platform and which client businesses it can access."
      />
      {!result.ok ? (
        <Alert variant="error" title="Could not load accounts">
          {result.error}
        </Alert>
      ) : (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Logins</CardTitle>
            <CardDescription>
              {result.data.accounts.length} accounts · active sessions are API sessions that have
              not expired.
            </CardDescription>
          </CardHeader>
          <CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Email</TableHead>
                  <TableHead>Name</TableHead>
                  <TableHead>Memberships</TableHead>
                  <TableHead>Sessions</TableHead>
                  <TableHead>Last seen</TableHead>
                  <TableHead>Joined</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {result.data.accounts.map((account) => (
                  <TableRow key={account.id}>
                    <TableCell>
                      <p className="font-medium">{account.email}</p>
                      {account.disabled_at ? (
                        <Badge variant="warning" className="mt-1">
                          Disabled
                        </Badge>
                      ) : null}
                    </TableCell>
                    <TableCell className="text-muted-foreground">{account.name || "—"}</TableCell>
                    <TableCell>
                      {account.memberships.length ? (
                        <div className="flex flex-wrap gap-1">
                          {account.memberships.map((member) => (
                            <Badge key={member.business_id} variant="outline">
                              {member.business_name} · {member.role}
                            </Badge>
                          ))}
                        </div>
                      ) : (
                        <span className="text-xs text-muted-foreground">No memberships</span>
                      )}
                    </TableCell>
                    <TableCell className="tabular-nums">{account.active_sessions}</TableCell>
                    <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
                      {account.last_seen_at ? relativeTime(account.last_seen_at) : "—"}
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
                      {formatDateTime(account.created_at)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}
    </>
  );
}
