import type { Metadata } from "next";
import Link from "next/link";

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
import { businessTimezone, getContact, getConversations, getPrimaryBusiness } from "@/lib/data";
import { formatDate, formatDateTime, formatTime, relativeTime } from "@/lib/format";
import { PAGE_SIZE, pageFrom, pageOffset, paginationHref } from "@/lib/pagination";
import type { Contact, Conversation, Message } from "@/lib/types";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Conversations",
};

interface PageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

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

function newestInboundTs(messages: Message[]): number | null {
  let newest: number | null = null;
  for (const message of messages) {
    if (message.role !== "user") continue;
    if (newest === null || message.ts > newest) newest = message.ts;
  }
  return newest;
}

export default async function ConversationsPage({ searchParams }: PageProps) {
  const params = await searchParams;
  const selectedCustomer = first(params.customer);
  const page = pageFrom(params.page);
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
  });
  const hasMore = listRes.items.length > PAGE_SIZE;
  const conversations = hasMore ? listRes.items.slice(0, PAGE_SIZE) : listRes.items;

  let selected: Conversation | undefined;
  let selectedContact: Contact | null = null;
  let threadError: string | null = null;
  let contactError: string | null = null;

  if (selectedCustomer) {
    const [threadRes, contactRes] = await Promise.all([
      apiGet<Message[]>(
        `/admin/businesses/${businessId}/messages?customer=${encodeURIComponent(selectedCustomer)}&limit=200`,
      ),
      getContact(businessId, selectedCustomer),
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
  }

  const optedOut = Boolean(selectedContact?.opted_out);
  const botPaused = Boolean(
    selectedContact?.automation_paused_until && Number(selectedContact.automation_paused_until) > now,
  );
  // Meta bases the window on the contact's last inbound message, which is also
  // what the API enforces. Fall back to the newest logged user message.
  const selectedWindowTs = selectedContact?.last_inbound_at ?? selected?.lastInboundTs ?? null;
  const windowOpen = isWithin24hWindow(selectedWindowTs, now);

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

      <div className="grid gap-5 lg:grid-cols-[20rem_minmax(0,1fr)]">
        <Card className={selected ? "hidden lg:block" : undefined}>
          <CardHeader className="border-b py-3">
            <CardTitle className="text-sm">
              {listRes.ok ? `${listRes.total} conversation${listRes.total === 1 ? "" : "s"}` : "Conversations"}
            </CardTitle>
          </CardHeader>
          <CardContent className="p-0">
            {conversations.length === 0 ? (
              <EmptyState
                className="m-3 border-0 bg-transparent"
                title="No conversations yet"
                description={
                  listRes.ok
                    ? "Messages will appear here once customers start chatting with the bot."
                    : "Messages could not be loaded."
                }
              />
            ) : (
              <>
                <ul className="max-h-[65vh] divide-y overflow-y-auto scrollbar-thin">
                  {conversations.map((conversation) => {
                    const active = conversation.customer === selectedCustomer;
                    const windowOpenForRow = isWithin24hWindow(conversation.last_inbound_at ?? null, now);
                    const href = paginationHref(
                      "/conversations",
                      { ...params, customer: conversation.customer },
                      page,
                    );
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
                            <span
                              className={`h-2 w-2 shrink-0 rounded-full ${windowOpenForRow ? "bg-emerald-500" : "bg-zinc-400"}`}
                              title={windowOpenForRow ? "24h window open" : "24h window closed"}
                              aria-hidden
                            />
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
                    <CardTitle className="truncate">{selected.name || selected.customer}</CardTitle>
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
                <p className="text-xs text-muted-foreground">
                  Last inbound:{` `}
                  {selectedWindowTs ? formatDateTime(selectedWindowTs, tz) : "none recorded"}
                </p>
              </CardHeader>
              <CardContent className="p-4">
                <div className="max-h-[60vh] space-y-3 overflow-y-auto scrollbar-thin">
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
              <div className="border-t bg-muted/20 p-4">
                <ReplyComposer
                  businessId={businessId}
                  phone={selected.customer}
                  windowOpen={windowOpen}
                  optedOut={optedOut}
                />
              </div>
            </>
          )}
        </Card>
      </div>
    </>
  );
}
