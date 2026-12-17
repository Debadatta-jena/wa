import type { Metadata } from "next";
import Link from "next/link";

import { ContactImportForm } from "@/components/contact-import-form";
import { ContactOptOutButton } from "@/components/contact-opt-out-button";
import { ContactTagsEditor } from "@/components/contact-tags-editor";
import { PageHeader } from "@/components/page-header";
import { Pagination } from "@/components/pagination";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { businessTimezone, getContacts, getPrimaryBusiness, getTags } from "@/lib/data";
import { formatDateTime, relativeTime } from "@/lib/format";
import { PAGE_SIZE, pageFrom, pageOffset } from "@/lib/pagination";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Contacts",
};

interface PageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export default async function ContactsPage({ searchParams }: PageProps) {
  const params = await searchParams;
  const page = pageFrom(params.page);
  const rawTag = Array.isArray(params.tag) ? params.tag[0] : params.tag;
  const tag = rawTag?.trim() ? rawTag.trim().toLowerCase() : null;
  const { business, reachable, error } = await getPrimaryBusiness();

  if (!business) {
    return (
      <>
        <PageHeader title="Contacts" description="Opt-in and opt-out status per customer." />
        <Alert variant={reachable ? "warning" : "error"} title={reachable ? "No business found" : "API unreachable"}>
          {reachable ? "Create a business through the admin API to see contacts." : error ?? "Could not reach the API server."}
        </Alert>
      </>
    );
  }

  const tz = businessTimezone(business);
  const [result, tagsResult] = await Promise.all([
    getContacts(business.id, { limit: PAGE_SIZE + 1, offset: pageOffset(page), tag }),
    getTags(business.id),
  ]);
  const rows = result.ok ? result.contacts : [];
  const hasMore = rows.length > PAGE_SIZE;
  const contacts = hasMore ? rows.slice(0, PAGE_SIZE) : rows;
  const tags = tagsResult.ok ? tagsResult.items : [];
  const suggestions = tags.map((entry) => entry.tag);
  const now = Date.now();

  const optedOut = contacts.filter(
    (contact) => contact.opted_out === true || contact.opted_out === 1,
  ).length;

  return (
    <>
      <PageHeader
        title="Contacts"
        description={
          result.ok
            ? `${contacts.length} contact${contacts.length === 1 ? "" : "s"} on this page · ${optedOut} opted out${tag ? ` · filtered by “${tag}”` : ""}.`
            : "Opt-in and opt-out status per customer."
        }
        actions={
          <>
            <a
              href={`/contacts/export${tag ? `?tag=${encodeURIComponent(tag)}` : ""}`}
              className={buttonVariants({ variant: "outline", size: "sm" })}
            >
              Export CSV
            </a>
            <Link
              href={tag ? `/contacts?tag=${encodeURIComponent(tag)}` : "/contacts"}
              className={buttonVariants({ variant: "outline", size: "sm" })}
            >
              Refresh
            </Link>
          </>
        }
      />

      <Card className="mb-6">
        <CardHeader className="pb-3">
          <CardTitle className="text-base">Import contacts from CSV</CardTitle>
          <CardDescription>
            Add or update contacts in bulk. Imported columns become personalisation variables such
            as {"{{city}}"} for campaigns; existing opt-outs are never cleared.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <ContactImportForm businessId={business.id} />
        </CardContent>
      </Card>

      {tags.length ? (
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <Link
            href="/contacts"
            aria-current={!tag ? "page" : undefined}
            className={buttonVariants({ variant: tag ? "outline" : "default", size: "sm" })}
          >
            All contacts
          </Link>
          {tags.map((entry) => {
            const active = tag === entry.tag;
            return (
              <Link
                key={entry.tag}
                href={`/contacts?tag=${encodeURIComponent(entry.tag)}`}
                aria-current={active ? "page" : undefined}
                className={buttonVariants({ variant: active ? "default" : "outline", size: "sm" })}
              >
                {entry.tag}
                <span className="ml-1 text-[11px] opacity-70">{entry.reachable}</span>
              </Link>
            );
          })}
        </div>
      ) : null}

      {!result.ok && result.notFound ? (
        <EmptyState
          title="Contact management is not available yet"
          description="The API does not expose the contacts endpoints in this build. Once they land, opt-in and opt-out controls will appear here. For now, contact status is managed by the bot via WhatsApp keywords (STOP / START)."
        />
      ) : !result.ok ? (
        <Alert variant="error" title="Could not load contacts">
          {result.error}
        </Alert>
      ) : contacts.length === 0 ? (
        <EmptyState
          title="No contacts yet"
          description="Contacts are created automatically when customers message the bot."
        />
      ) : (
        <>
          <Card className="hidden md:block">
            <CardContent className="p-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Customer</TableHead>
                    <TableHead>Phone</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Tags</TableHead>
                    <TableHead>Last inbound</TableHead>
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {contacts.map((contact) => {
                    const isOut = contact.opted_out === true || contact.opted_out === 1;
                    return (
                      <TableRow key={contact.phone}>
                        <TableCell className="font-medium">{contact.name || "—"}</TableCell>
                        <TableCell className="whitespace-nowrap">{contact.phone}</TableCell>
                        <TableCell>
                          <Badge variant={isOut ? "destructive" : "success"}>
                            {isOut ? "opted out" : "subscribed"}
                          </Badge>
                        </TableCell>
                        <TableCell>
                          <div className="flex flex-wrap items-center gap-1">
                            {(contact.tags ?? []).length ? (
                              (contact.tags ?? []).map((contactTag) => (
                                <Badge key={contactTag} variant="outline">
                                  {contactTag}
                                </Badge>
                              ))
                            ) : (
                              <span className="text-xs text-muted-foreground">—</span>
                            )}
                            {Object.entries(contact.attributes ?? {}).map(([key, value]) => (
                              <Badge key={key} variant="secondary">
                                {key}: {value}
                              </Badge>
                            ))}
                          </div>
                          <div className="mt-2">
                            <ContactTagsEditor
                              businessId={business.id}
                              phone={contact.phone}
                              contactLabel={contact.name || contact.phone}
                              tags={contact.tags ?? []}
                              suggestions={suggestions}
                            />
                          </div>
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground">
                          {contact.last_inbound_at ? (
                            <>
                              {formatDateTime(contact.last_inbound_at, tz)}
                              <span className="block">{relativeTime(contact.last_inbound_at, now)}</span>
                            </>
                          ) : (
                            "—"
                          )}
                        </TableCell>
                        <TableCell className="text-right">
                          <ContactOptOutButton
                            businessId={business.id}
                            phone={contact.phone}
                            optedOut={isOut}
                          />
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </CardContent>
          </Card>

          <div className="space-y-3 md:hidden">
            {contacts.map((contact) => {
              const isOut = contact.opted_out === true || contact.opted_out === 1;
              return (
                <Card key={contact.phone}>
                  <CardContent className="space-y-3 p-4">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="truncate font-medium">{contact.name || contact.phone}</p>
                        {contact.name ? (
                          <p className="text-sm text-muted-foreground">{contact.phone}</p>
                        ) : null}
                      </div>
                      <Badge variant={isOut ? "destructive" : "success"}>
                        {isOut ? "opted out" : "subscribed"}
                      </Badge>
                    </div>
                    <div className="text-xs">
                      <p className="text-muted-foreground">Last inbound</p>
                      <p>{contact.last_inbound_at ? formatDateTime(contact.last_inbound_at, tz) : "—"}</p>
                    </div>
                    <div className="space-y-2">
                      <div className="flex flex-wrap items-center gap-1">
                        {(contact.tags ?? []).length ? (
                          (contact.tags ?? []).map((contactTag) => (
                            <Badge key={contactTag} variant="outline">
                              {contactTag}
                            </Badge>
                          ))
                        ) : (
                          <span className="text-xs text-muted-foreground">No tags</span>
                        )}
                      </div>
                      <ContactTagsEditor
                        businessId={business.id}
                        phone={contact.phone}
                        contactLabel={contact.name || contact.phone}
                        tags={contact.tags ?? []}
                        suggestions={suggestions}
                      />
                    </div>
                    <div className="flex justify-end">
                      <ContactOptOutButton
                        businessId={business.id}
                        phone={contact.phone}
                        optedOut={isOut}
                      />
                    </div>
                  </CardContent>
                </Card>
              );
            })}
          </div>

          <Pagination
            page={page}
            hasMore={hasMore}
            pathname="/contacts"
            params={params}
          />
        </>
      )}
    </>
  );
}
