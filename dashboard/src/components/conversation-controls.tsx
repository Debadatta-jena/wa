"use client";

import * as React from "react";
import { useActionState } from "react";

import type { ActionState } from "@/actions/bookings";
import { updateConversationAction } from "@/actions/messages";
import { Button } from "@/components/ui/button";
import type { TeamMember } from "@/lib/types";

const initialState: ActionState = {};

const STATUSES: Array<{ value: string; label: string }> = [
  { value: "open", label: "Open" },
  { value: "pending", label: "Pending" },
  { value: "resolved", label: "Resolved" },
];

interface ConversationControlsProps {
  businessId: number;
  phone: string;
  status: string;
  assignedUserId: number | null;
  team: TeamMember[];
}

/** Assignment picker and open/pending/resolved buttons for the thread header. */
export function ConversationControls({
  businessId,
  phone,
  status,
  assignedUserId,
  team,
}: ConversationControlsProps) {
  const [statusState, statusAction, statusPending] = useActionState(
    updateConversationAction,
    initialState,
  );
  const [assignState, assignAction, assignPending] = useActionState(
    updateConversationAction,
    initialState,
  );
  const [assignee, setAssignee] = React.useState(
    assignedUserId ? String(assignedUserId) : "",
  );

  React.useEffect(() => {
    setAssignee(assignedUserId ? String(assignedUserId) : "");
  }, [assignedUserId]);

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <div className="inline-flex items-center gap-1 rounded-lg border p-1" role="group" aria-label="Conversation status">
          {STATUSES.map((item) => {
            const active = item.value === status;
            return (
              <form key={item.value} action={statusAction}>
                <input type="hidden" name="businessId" value={businessId} />
                <input type="hidden" name="phone" value={phone} />
                <button
                  type="submit"
                  name="status"
                  value={item.value}
                  disabled={statusPending || active}
                  aria-pressed={active}
                  className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors disabled:cursor-default ${
                    active
                      ? "bg-foreground text-background"
                      : "text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
                  }`}
                >
                  {item.label}
                </button>
              </form>
            );
          })}
        </div>

        <form action={assignAction} className="flex items-center gap-1.5">
          <input type="hidden" name="businessId" value={businessId} />
          <input type="hidden" name="phone" value={phone} />
          <label htmlFor="conversation-assignee" className="sr-only">
            Assigned to
          </label>
          <select
            id="conversation-assignee"
            name="assigned_user_id"
            value={assignee}
            onChange={(event) => setAssignee(event.target.value)}
            className="h-8 max-w-[11rem] rounded-md border border-input bg-background px-2 text-xs shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <option value="">Unassigned</option>
            {team.map((member) => (
              <option key={member.id} value={member.id}>
                {member.name || member.email}
                {member.is_me ? " (you)" : ""}
              </option>
            ))}
          </select>
          <Button type="submit" variant="outline" size="sm" disabled={assignPending}>
            {assignPending ? "Saving…" : "Assign"}
          </Button>
        </form>
      </div>

      {statusState.error ? (
        <p className="text-[11px] leading-snug text-red-600 dark:text-red-400">{statusState.error}</p>
      ) : null}
      {statusState.ok ? (
        <p className="text-[11px] leading-snug text-emerald-600 dark:text-emerald-400">
          {statusState.message}
        </p>
      ) : null}
      {assignState.error ? (
        <p className="text-[11px] leading-snug text-red-600 dark:text-red-400">{assignState.error}</p>
      ) : null}
      {assignState.ok ? (
        <p className="text-[11px] leading-snug text-emerald-600 dark:text-emerald-400">
          {assignState.message}
        </p>
      ) : null}
    </div>
  );
}
