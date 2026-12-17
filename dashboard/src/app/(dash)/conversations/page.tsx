import type { Metadata } from "next";
import Link from "next/link";

import { ConversationControls } from "@/components/conversation-controls";
import { ConversationNotes } from "@/components/conversation-notes";
import { CswCountdown } from "@/components/csw-countdown";
import { PageHeader } from "@/components/page-header";
import { Pagination } from "@/components/pagination";
import { ReplyComposer } from "@/components/reply-composer";
import { ResumeBotButton } from "@/components/resume-bot-button";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { apiGet } from "@/lib/api";
import { isWithin24hWindow } from "@/lib/conversations";
import {
  businessTimezone,
  getCannedResponses,
  getContact,
  getConversationDetail,
  getConversations,
  getPrimaryBusiness,
  getTeam,
} from "@/lib/data";
import { formatDate, formatDateTime, formatTime, relativeTime } from "@/lib/format";
import { PAGE_SIZE, pageFrom, pageOffset, paginationHref } from "@/lib/pagination";
import type {
  CannedResponse,
  Contact,
  Conversation,
  ConversationNote,
  Message,
  TeamMember,
} from "@/lib/types";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Conversations",
};

interface PageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

const STATUS_FILTERS = [
  { value: "", label: "All" },
  { value: "open", label: "Open" },
  { value: "pending", label: "Pending" },
  { value: "resolved", label: "Resolved" },
] as const;

const ASSIGNED_FILTERS = [
  { value: "", label: "Everyone" },
  { value: "me", label: "Assigned to me" },
  { value: "unassigned", label: "Unassigned" },
] as const;

function first(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) return value[0];
  return value;
}

function statusBadge(status?: string | null, errorCode?: number | null) {
  if (errorCode) return <Badge variant="destructive">error {errorCode}</Badge>;
  switch (status) {
    case "read":
      return <Badge variant="success">read</Badge>;
    case "delivered":
      return <Badge variant="secondary">delivered</Badge>;
    case "sent":
      return <Badge variant="outline">sent</Badge>;
    case "failed":
      return <Badge variant="destructive">failed</Badge>;
    case "pending":
      return <Badge variant="warning">pending</Badge>;
    default:
      return status ? <Badge variant="outline">{status}</Badge> : null;
  }
}

function conversationStatusBadge(status?: string | null) {
  switch (status) {
    case "resolved":
      return <Badge variant="secondary">resolved</Badge>;
    case "pending":
      return <Badge variant="warning">pending</Badge>;
    default:
      return <Badge variant="outline">open</Badge>;
  }
}

function initialsOf(name?: string | null, fallback?: string): string {
  const words = String(name ?? "").trim().split(/\s+/).filter(Boolean);
  if (words.length) {
    return words
      .slice(0, 2)
      .map((word) => word[0]?.toUpperCase() ?? "")
      .join("");
  }
  return (fallback ?? "?").slice(0, 2).toUpperCase();
}

function newestInboundTs(messages: Message[]): number | null {
  let newest: number | null = null;
  for (const message of messages) {
    if (message.role !== "user") continue;
    if (newest === null || message.ts > newest) newest = message.ts;
  }
  return newest;
}

function FilterPills({
  items,
  active,
  hrefFor,
}: {
  items: ReadonlyArray<{ value: string; label: string }>;
  active: string;
  hrefFor: (value: string) => string;
}) {
  return (
    <div className="flex flex-wrap gap-1">
      {items.map((item) => {
        const isActive = item.value === active;
        return (
          <Link
            key={item.value || "all"}
            href={hrefFor(item.value)}
            aria-current={isActive ? "true" : undefined}
            className={`rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors ${
              isActive
                ? "bg-foreground text-background"
                : "text-muted-foreground hover:bg-muted hover:text-foreground"
            }`}
          >
            {item.label}
          </Link>
        );
      })}
    </div>
  );
}

export default async function ConversationsPage({ searchParams }: PageProps) {
  const params = await searchParams;
  const selectedCustomer = first(params.customer);
  const page = pageFrom(params.page);
  const rawStatus = first(params.status);
  const statusFilter =
    rawStatus && STATUS_FILTERS.some((item) => item.value === rawStatus) ? rawStatus : "";
  const rawAssigned = first(params.assigned);
  const assignedFilter =
    rawAssigned && ASSIGNED_FILTERS.some((item) => item.value === rawAssigned) ? rawAssigned : "";

  const { business, reachable, error } = await getPrimaryBusiness();

  if (!business) {
    return (
      <>
        <PageHeader title="Conversations" description="Reply to customers as staff." />
        <Alert variant={reachable ? "warning" : "error"} title={reachable ? "No business found" : "API unreachable"}>
          {reachable ? "Create a business through the admin API to see conversations." : error ?? "Could not reach the API server."}
        </Alert>
      </>
    );
  }

  const businessId = business.id;
  const tz = businessTimezone(business);
  const now = Date.now();

  const listRes = await getConversations(businessId, {
    limit: PAGE_SIZE + 1,
    offset: pageOffset(page),
    status: statusFilter || null,
    assigned: assignedFilter || null,
  });
  const hasMore = listRes.items.length > PAGE_SIZE;
  const conversations = hasMore ? listRes.items.slice(0, PAGE_SIZE) : listRes.items;

  let selected: Conversation | undefined;
  let selectedContact: Contact | null = null;
  let threadError: string | null = null;
  let contactError: string | null = null;
  let inboxError: string | null = null;
  let notes: ConversationNote[] = [];
  let conversationStatus = "open";
  let assignedUserId: number | null = null;
  let cswExpiresAt: number | null = null;
  let team: TeamMember[] = [];
  let canned: CannedResponse[] = [];

  if (selectedCustomer) {
    const [threadRes, contactRes, detailRes, teamLoad, cannedLoad] = await Promise.all([
      apiGet<Message[]>(
        `/admin/businesses/${businessId}/messages?customer=${encodeURIComponent(selectedCustomer)}&limit=200`,
      ),
      getContact(businessId, selectedCustomer),
      getConversationDetail(businessId, selectedCustomer),
      getTeam(businessId),
      getCannedResponses(businessId),
    ]);

    if (threadRes.ok) {
      // API returns newest first; a thread should read oldest first.
      const ascending = [...threadRes.data].sort((a, b) =>
        a.ts === b.ts ? a.id - b.id : a.ts - b.ts,
      );
      const latest = ascending[ascending.length - 1];
      if (latest) {
        selected = {
          customer: selectedCustomer,
          name: null,
          lastMessage: latest,
          messages: ascending,
          lastInboundTs: newestInboundTs(ascending),
        };
      }
    } else {
      threadError = threadRes.error;
    }

    if (contactRes.ok) {
      selectedContact = contactRes.contact;
      if (selected) selected.name = selectedContact?.name ?? null;
    } else {
      contactError = contactRes.error;
    }

    if (detailRes.ok && detailRes.detail) {
      notes = detailRes.detail.notes;
      conversationStatus = String(detailRes.detail.state.status || "open");
      assignedUserId = detailRes.detail.state.assigned_user_id ?? null;
      cswExpiresAt = detailRes.detail.csw_expires_at ?? null;
    } else if (!detailRes.notFound) {
      inboxError = detailRes.error;
    }

    team = teamLoad;
    canned = cannedLoad.items;
  }

  const optedOut = Boolean(selectedContact?.opted_out);
  const botPaused = Boolean(
    selectedContact?.automation_paused_until && Number(selectedContact.automation_paused_until) > now,
  );
  // Meta bases the window on the contact's last inbound message, which is also
  // what the API enforces. Fall back to the newest logged user message.
  const selectedWindowTs = selectedContact?.last_inbound_at ?? selected?.lastInboundTs ?? null;
  const windowOpen = isWithin24hWindow(selectedWindowTs, now);
  const effectiveCsw =
    cswExpiresAt ?? (selectedWindowTs ? Number(selectedWindowTs) + 24 * 60 * 60 * 1000 : null);

  return (
    <>
      <PageHeader
        title="Conversations"
        description={`Reply as staff${tz ? ` · times in ${tz}` : ""}.`}
        actions={
          <Link
            href={paginationHref("/conversations", params, page)}
            className={buttonVariants({ variant: "outline", size: "sm" })}
          >
            Refresh
          </Link>
        }
      />

      {!listRes.ok ? (
        <Alert variant="error" title="Could not load messages" className="mb-5">
          {listRes.error}
        </Alert>
      ) : null}
      {threadError ? (
        <Alert variant="error" title="Could not load this conversation" className="mb-5">
          {threadError}
        </Alert>
      ) : null}
      {contactError ? (
        <Alert variant="warning" title="Contact state unavailable" className="mb-5">
          {contactError}
        </Alert>
      ) : null}
      {inboxError ? (
        <Alert variant="warning" title="Conversation controls unavailable" className="mb-5">
          {inboxError}
        </Alert>
      ) : null}

      <div className="grid gap-5 lg:grid-cols-[20rem_minmax(0,1fr)]">
        <Card className={selected ? "hidden lg:block" : undefined}>
          <CardHeader className="border-b py-3">
            <CardTitle className="text-sm">
              {listRes.ok ? `${listRes.total} conversation${listRes.total === 1 ? "" : "s"}` : "Conversations"}
            </CardTitle>
          </CardHeader>
          <CardContent className="p-0">
            <div className="space-y-2 border-b p-3">
              <FilterPills
                items={STATUS_FILTERS}
                active={statusFilter}
                hrefFor={(value) =>
                  paginationHref(
                    "/conversations",
                    {
                      ...params,
                      status: value || undefined,
                      page: undefined,
                    },
                    1,
                  )
                }
              />
              <FilterPills
                items={ASSIGNED_FILTERS}
                active={assignedFilter}
                hrefFor={(value) =>
                  paginationHref(
                    "/conversations",
                    {
                      ...params,
                      assigned: value || undefined,
                      page: undefined,
                    },
                    1,
                  )
                }
              />
            </div>
            {conversations.length === 0 ? (
              <EmptyState
                className="m-3 border-0 bg-transparent"
                title={statusFilter || assignedFilter ? "No matching conversations" : "No conversations yet"}
                description={
                  listRes.ok
                    ? statusFilter || assignedFilter
                      ? "Try a different filter, or clear the filters to see every conversation."
                      : "Messages will appear here once customers start chatting with the bot."
                    : "Messages could not be loaded."
                }
              />
            ) : (
              <>
                <ul className="max-h-[60vh] divide-y overflow-y-auto scrollbar-thin">
                  {conversations.map((conversation) => {
                    const active = conversation.customer === selectedCustomer;
                    const windowOpenForRow = isWithin24hWindow(conversation.last_inbound_at ?? null, now);
                    const href = paginationHref(
                      "/conversations",
                      { ...params, customer: conversation.customer },
                      page,
                    );
                    const convStatus = String(conversation.status || "open");
                    return (
                      <li key={conversation.customer}>
                        <Link
                          href={href}
                          aria-current={active ? "true" : undefined}
                          className={`flex flex-col gap-1 px-4 py-3 transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${
                            active ? "bg-muted/60" : ""
                          }`}
                        >
                          <span className="flex items-center justify-between gap-2">
                            <span className="truncate text-sm font-medium">
                              {conversation.name || conversation.customer}
                            </span>
                            <span className="shrink-0 text-[11px] text-muted-foreground">
                              {relativeTime(conversation.last_ts, now)}
                            </span>
                          </span>
                          <span className="flex items-center justify-between gap-2">
                            <span className="truncate text-xs text-muted-foreground">
                              {conversation.last_role === "assistant"
                                ? conversation.last_author === "human"
                                  ? "You: "
                                  : "Bot: "
                                : ""}
                              {conversation.last_body}
                            </span>
                            <span className="flex shrink-0 items-center gap-1.5">
                              {conversation.notes_count ? (
                                <span
                                  title={`${conversation.notes_count} internal note${conversation.notes_count === 1 ? "" : "s"}`}
                                  className="text-[10px] text-muted-foreground"
                                >
                                  📝{conversation.notes_count}
                                </span>
                              ) : null}
                              {conversation.assignee_name ? (
                                <span
                                  title={`Assigned to ${conversation.assignee_name}`}
                                  className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-sky-100 text-[9px] font-semibold text-sky-800 dark:bg-sky-900/50 dark:text-sky-200"
                                >
                                  {initialsOf(conversation.assignee_name, conversation.assignee_email ?? undefined)}
                                </span>
                              ) : null}
                              <span
                                className={`h-2 w-2 rounded-full ${windowOpenForRow ? "bg-emerald-500" : "bg-zinc-400"}`}
                                title={windowOpenForRow ? "24h window open" : "24h window closed"}
                                aria-hidden
                              />
                              <span className="sr-only">{convStatus}</span>
                              {convStatus === "pending" ? (
                                <span className="h-1.5 w-1.5 rounded-full bg-amber-500" title="Pending" aria-hidden />
                              ) : null}
                            </span>
                          </span>
                        </Link>
                      </li>
                    );
                  })}
                </ul>
                <div className="border-t p-3 pb-1">
                  <Pagination
                    page={page}
                    hasMore={hasMore}
                    pathname="/conversations"
                    params={params}
                    total={listRes.total}
                  />
                </div>
              </>
            )}
          </CardContent>
        </Card>

        <Card className={selected ? undefined : "hidden lg:block"}>
          {!selected ? (
            <CardContent className="p-0">
              <EmptyState
                className="m-4 border-0 bg-transparent"
                title="Select a conversation"
                description="Pick a customer on the left to read the full message thread."
              />
            </CardContent>
          ) : (
            <>
              <CardHeader className="border-b">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <CardTitle className="truncate">{selected.name || selected.customer}</CardTitle>
                      {conversationStatusBadge(conversationStatus)}
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {selected.name ? `${selected.customer} · ` : ""}
                      {selected.messages.length} message{selected.messages.length === 1 ? "" : "s"}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center justify-end gap-2">
                    <Link
                      href={paginationHref("/conversations", { ...params, customer: undefined }, page)}
                      className={buttonVariants({ variant: "ghost", size: "sm", className: "lg:hidden" })}
                    >
                      Back
                    </Link>
                    {botPaused ? <Badge variant="warning">Bot paused</Badge> : null}
                    <Badge variant={windowOpen ? "success" : "secondary"}>
                      {windowOpen ? "24h window open" : "24h window closed"}
                    </Badge>
                    {botPaused ? <ResumeBotButton businessId={businessId} phone={selected.customer} /> : null}
                  </div>
                </div>

                <div className="mt-2">
                  <ConversationControls
                    businessId={businessId}
                    phone={selected.customer}
                    status={conversationStatus}
                    assignedUserId={assignedUserId}
                    team={team}
                  />
                </div>

                <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                  <span>
                    Last inbound:{` `}
                    {selectedWindowTs ? formatDateTime(selectedWindowTs, tz) : "none recorded"}
                  </span>
                  <CswCountdown expiresAt={effectiveCsw} />
                </div>
              </CardHeader>
              <CardContent className="p-4">
                <div className="max-h-[55vh] space-y-3 overflow-y-auto scrollbar-thin">
                  {selected.messages.map((message, index) => {
                    const previous = selected.messages[index - 1];
                    const showDate = !previous || formatDate(previous.ts, tz) !== formatDate(message.ts, tz);
                    const assistant = message.role === "assistant";
                    const human = message.author === "human";
                    return (
                      <div key={message.id}>
                        {showDate ? (
                          <p className="my-3 text-center text-[11px] font-medium text-muted-foreground">
                            {formatDate(message.ts, tz)}
                          </p>
                        ) : null}
                        <div className={`flex ${assistant ? "justify-start" : "justify-end"}`}>
                          <div className={`max-w-[85%] sm:max-w-[75%] ${assistant ? "" : "items-end"}`}>
                            <div
                              className={`mb-1 flex items-center gap-2 text-[11px] text-muted-foreground ${
                                assistant ? "" : "justify-end"
                              }`}
                            >
                              <span className="font-medium">
                                {human ? "Staff" : assistant ? "Bot" : "Customer"}
                              </span>
                              <span>{formatTime(message.ts, tz)}</span>
                            </div>
                            <div
                              className={`whitespace-pre-wrap break-words rounded-lg px-3 py-2 text-sm shadow-sm ${
                                assistant
                                  ? human
                                    ? "rounded-tl-sm border border-sky-200 bg-sky-50 dark:border-sky-900 dark:bg-sky-950/40"
                                    : "rounded-tl-sm border bg-card"
                                  : "rounded-tr-sm bg-emerald-600 text-white"
                              }`}
                            >
                              {message.body}
                            </div>
                            {assistant ? (
                              <div className="mt-1 flex justify-end">
                                {statusBadge(message.status, message.error_code)}
                              </div>
                            ) : null}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </CardContent>
              <div className="border-t bg-amber-50/40 p-4 dark:bg-amber-950/10">
                <ConversationNotes
                  businessId={businessId}
                  phone={selected.customer}
                  notes={notes}
                  timezone={tz}
                />
              </div>
              <div className="border-t bg-muted/20 p-4">
                <ReplyComposer
                  businessId={businessId}
                  phone={selected.customer}
                  windowOpen={windowOpen}
                  optedOut={optedOut}
                  cannedResponses={canned}
                />
              </div>
            </>
          )}
        </Card>
      </div>
    </>
  );
}
