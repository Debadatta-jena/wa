import type { Metadata } from "next";

import { PageHeader } from "@/components/page-header";
import { TemplateRowActions, TemplateSyncButton } from "@/components/template-row-actions";
import { TemplateStudioForm } from "@/components/template-studio";
import { Alert } from "@/components/ui/alert";
import { Badge, type BadgeProps } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { apiGet } from "@/lib/api";
import { businessTimezone, getPrimaryBusiness } from "@/lib/data";
import { formatDateTime } from "@/lib/format";
import type { MessageTemplate } from "@/lib/types";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Templates",
};

function statusVariant(status: string): NonNullable<BadgeProps["variant"]> {
  switch (status) {
    case "approved":
      return "success";
    case "pending":
      return "warning";
    case "rejected":
      return "destructive";
    case "paused":
    case "disabled":
      return "outline";
    default:
      return "secondary";
  }
}

export default async function TemplatesPage() {
  const { business, reachable, error } = await getPrimaryBusiness();
  if (!business) {
    return (
      <>
        <PageHeader title="Templates" description="Draft, submit and track WhatsApp message templates." />
        <Alert variant={reachable ? "warning" : "error"} title={reachable ? "No business found" : "API unreachable"}>
          {reachable
            ? "Create a business through the admin API to manage templates."
            : error ?? "Could not reach the API server."}
        </Alert>
      </>
    );
  }

  const result = await apiGet<MessageTemplate[]>(`/admin/businesses/${business.id}/templates`);
  const templates = result.ok && Array.isArray(result.data) ? result.data : [];
  const unsupported = !result.ok && result.notFound;
  const tz = businessTimezone(business);

  return (
    <>
      <PageHeader
        title="Templates"
        description="Create message templates, submit them to Meta for approval and track their status. Approved templates can be used in broadcasts."
        actions={<TemplateSyncButton businessId={business.id} />}
      />

      {!result.ok && !unsupported ? (
        <Alert variant="error" title="Could not load templates" className="mb-5">
          {result.error}
        </Alert>
      ) : null}
      {unsupported ? (
        <Alert variant="warning" title="Template studio needs the latest API" className="mb-5">
          The booking bot server does not expose the template endpoints yet. Deploy the current
          version of <span className="font-mono">wa-bot</span>.
        </Alert>
      ) : null}

      <Card className="mb-6">
        <CardHeader>
          <CardTitle>New template</CardTitle>
          <CardDescription>
            Drafts are stored locally first. Submitting sends the template to Meta, which reviews
            it before it can be used for business-initiated messages.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <TemplateStudioForm businessId={business.id} />
        </CardContent>
      </Card>

      <section aria-labelledby="templates-heading">
        <h2 id="templates-heading" className="mb-3 text-base font-semibold">
          Your templates
        </h2>
        {templates.length === 0 ? (
          <EmptyState
            title={result.ok ? "No templates yet" : "Templates unavailable"}
            description={
              result.ok
                ? "Save a draft above, then submit it to Meta for approval."
                : result.error
            }
          />
        ) : (
          <div className="space-y-4">
            {templates.map((template) => {
              const editable = template.status === "draft" || template.status === "rejected";
              return (
                <Card key={template.id}>
                  <CardHeader className="pb-3">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0">
                        <CardTitle className="flex flex-wrap items-center gap-2 text-base">
                          <span className="font-mono">{template.name}</span>
                          <Badge variant={statusVariant(template.status)} className="capitalize">
                            {template.status}
                          </Badge>
                          <Badge variant="outline">{template.category}</Badge>
                          <Badge variant="outline">{template.language}</Badge>
                        </CardTitle>
                        <CardDescription className="mt-1">
                          #{template.id}
                          {template.meta_template_id
                            ? ` · Meta id ${template.meta_template_id}`
                            : ""}
                          {template.submitted_at
                            ? ` · submitted ${formatDateTime(template.submitted_at, tz)}`
                            : ""}
                        </CardDescription>
                      </div>
                      <TemplateRowActions
                        businessId={business.id}
                        templateId={template.id}
                        canSubmit={editable}
                        canDelete={editable}
                      />
                    </div>
                  </CardHeader>
                  <CardContent className="space-y-3">
                    {template.rejected_reason ? (
                      <Alert variant="error" title="Rejected by Meta">
                        {template.rejected_reason}
                      </Alert>
                    ) : null}
                    <div className="rounded-md border bg-muted/40 p-3 text-sm">
                      {template.header_text ? (
                        <p className="font-semibold">{template.header_text}</p>
                      ) : null}
                      <p className="whitespace-pre-wrap">{template.body_text}</p>
                      {template.footer_text ? (
                        <p className="mt-1 text-xs text-muted-foreground">{template.footer_text}</p>
                      ) : null}
                      {Array.isArray(template.buttons) && template.buttons.length ? (
                        <div className="mt-2 flex flex-wrap gap-2">
                          {template.buttons.map((button, index) => (
                            <span
                              key={`${button.text}-${index}`}
                              className="rounded-full border bg-background px-3 py-1 text-xs font-medium"
                            >
                              {button.text}
                              {button.url ? ` → ${button.url}` : ""}
                              {button.phone_number ? ` → ${button.phone_number}` : ""}
                            </span>
                          ))}
                        </div>
                      ) : null}
                    </div>
                    {Array.isArray(template.examples) && template.examples.length ? (
                      <p className="text-xs text-muted-foreground">
                        Example values: {template.examples.join(" · ")}
                      </p>
                    ) : null}
                  </CardContent>
                </Card>
              );
            })}
          </div>
        )}
      </section>
    </>
  );
}
