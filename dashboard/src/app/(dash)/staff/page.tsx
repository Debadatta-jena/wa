import type { Metadata } from "next";

import { InviteStaffForm } from "@/components/invite-staff-form";
import { PageHeader } from "@/components/page-header";
import { RemoveStaffButton } from "@/components/remove-staff-button";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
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
  title: "Staff",
};

interface Member {
  id: number;
  email: string;
  name?: string | null;
  role: string;
  created_at?: number | null;
}

interface Invitation {
  id: number;
  email: string;
  role: string;
  created_at?: number | null;
}

export default async function StaffPage() {
  const { business, reachable, error } = await getPrimaryBusiness();

  if (!business) {
    return (
      <>
        <PageHeader title="Staff" description="People who can access this business." />
        <Alert variant={reachable ? "warning" : "error"} title={reachable ? "No business found" : "API unreachable"}>
          {reachable ? "Create a business first." : error ?? "Could not reach the API server."}
        </Alert>
      </>
    );
  }

  if (business.role !== "owner") {
    return (
      <>
        <PageHeader title="Staff" description="People who can access this business." />
        <Alert variant="warning" title="Owner access required">
          Only an owner can see and manage staff.
        </Alert>
      </>
    );
  }

  const result = await apiGet<{ members: Member[]; invitations: Invitation[] }>(
    `/admin/businesses/${business.id}/staff`,
  );

  if (!result.ok) {
    return (
      <>
        <PageHeader title="Staff" description="People who can access this business." />
        <Alert variant="error" title="Staff list unavailable">
          {result.error}
        </Alert>
      </>
    );
  }

  const members = Array.isArray(result.data?.members) ? result.data.members : [];
  const invitations = Array.isArray(result.data?.invitations) ? result.data.invitations : [];

  return (
    <>
      <PageHeader
        title="Staff"
        description="Owners manage everything; staff manage bookings and conversations."
      />

      <Card className="mb-5">
        <CardHeader>
          <CardTitle>Invite a teammate</CardTitle>
          <CardDescription>
            If they do not have an account yet, the invitation link lets them create one.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <InviteStaffForm businessId={business.id} />
        </CardContent>
      </Card>

      <Card className="mb-5">
        <CardHeader>
          <CardTitle>Members</CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          {members.length === 0 ? (
            <EmptyState className="m-4" title="No members" description="Invite someone above." />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Email</TableHead>
                  <TableHead>Name</TableHead>
                  <TableHead>Role</TableHead>
                  <TableHead>Since</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {members.map((member) => (
                  <TableRow key={member.id}>
                    <TableCell className="font-medium">{member.email}</TableCell>
                    <TableCell>{member.name ?? "—"}</TableCell>
                    <TableCell>
                      <Badge variant={member.role === "owner" ? "default" : "secondary"}>{member.role}</Badge>
                    </TableCell>
                    <TableCell className="text-xs text-muted-foreground">
                      {member.created_at ? formatDateTime(member.created_at) : "—"}
                    </TableCell>
                    <TableCell className="text-right">
                      <RemoveStaffButton businessId={business.id} userId={member.id} label={member.email} />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Pending invitations</CardTitle>
          <CardDescription>Invitations expire after 7 days.</CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          {invitations.length === 0 ? (
            <EmptyState className="m-4" title="No pending invitations" description="Everyone invited has joined." />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Email</TableHead>
                  <TableHead>Role</TableHead>
                  <TableHead>Invited</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {invitations.map((invitation) => (
                  <TableRow key={invitation.id}>
                    <TableCell className="font-medium">{invitation.email}</TableCell>
                    <TableCell>
                      <Badge variant="secondary">{invitation.role}</Badge>
                    </TableCell>
                    <TableCell className="text-xs text-muted-foreground">
                      {invitation.created_at ? formatDateTime(invitation.created_at) : "—"}
                    </TableCell>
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
