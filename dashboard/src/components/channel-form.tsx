"use client";

import * as React from "react";
import { useActionState } from "react";

import {
  saveChannelAction,
  subscribeChannelAction,
  testChannelAction,
  type ChannelState,
} from "@/actions/channel";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatDateTime } from "@/lib/format";
import type { ChannelStatus } from "@/lib/types";

const initialState: ChannelState = {};

interface ChannelManagerProps {
  businessId: number;
  channel: ChannelStatus;
  timezone?: string | null;
}

function StateMessage({ state }: { state: ChannelState }) {
  if (state.error) {
    return (
      <Alert variant="error" className="mt-3">
        {state.error}
        {state.details?.length ? (
          <ul className="mt-1 list-disc pl-5">
            {state.details.map((detail) => (
              <li key={detail}>{detail}</li>
            ))}
          </ul>
        ) : null}
      </Alert>
    );
  }
  if (state.ok && state.message) {
    return (
      <Alert variant="success" className="mt-3">
        {state.message}
      </Alert>
    );
  }
  return null;
}

export function ChannelManager({ businessId, channel, timezone }: ChannelManagerProps) {
  const [saveState, saveAction, saving] = useActionState(saveChannelAction, initialState);
  const [testState, testAction, testing] = useActionState(testChannelAction, initialState);
  const [subscribeState, subscribeAction, subscribing] = useActionState(
    subscribeChannelAction,
    initialState,
  );
  const [clear, setClear] = React.useState({ token: false, secret: false, verify: false });

  return (
    <div className="space-y-5">
      <Card>
        <CardHeader>
          <CardTitle className="flex flex-wrap items-center gap-2">
            Connection status
            {channel.connected ? (
              <Badge variant="success">Connected</Badge>
            ) : (
              <Badge variant="warning">Not connected</Badge>
            )}
            {channel.token_unreadable ? <Badge variant="destructive">Token unreadable</Badge> : null}
          </CardTitle>
          <CardDescription>
            Each business connects its own Meta WhatsApp Cloud API app. Secrets are encrypted at
            rest and never shown again after saving.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 text-sm sm:grid-cols-2 lg:grid-cols-3">
          <div>
            <p className="text-xs uppercase tracking-wide text-muted-foreground">Phone number ID</p>
            <p className="mt-0.5 font-medium break-all">{channel.phone_number_id || "—"}</p>
          </div>
          <div>
            <p className="text-xs uppercase tracking-wide text-muted-foreground">WABA ID</p>
            <p className="mt-0.5 font-medium break-all">{channel.wa_waba_id || "—"}</p>
          </div>
          <div>
            <p className="text-xs uppercase tracking-wide text-muted-foreground">Access token</p>
            <p className="mt-0.5 font-medium">
              {channel.token_configured
                ? channel.token_hint || "Configured (unreadable)"
                : channel.platform_token_fallback
                  ? "Using platform fallback token"
                  : "Not configured"}
            </p>
          </div>
          <div>
            <p className="text-xs uppercase tracking-wide text-muted-foreground">Meta app secret</p>
            <p className="mt-0.5 font-medium">
              {channel.app_secret_configured ? "Configured" : "Not configured"}
            </p>
          </div>
          <div>
            <p className="text-xs uppercase tracking-wide text-muted-foreground">Webhook verify token</p>
            <p className="mt-0.5 font-medium">
              {channel.webhook_verify_token_configured
                ? channel.webhook_verify_token_hint || "Configured"
                : channel.platform_verify_token_configured
                  ? "Using platform verify token"
                  : "Not configured"}
            </p>
          </div>
          <div>
            <p className="text-xs uppercase tracking-wide text-muted-foreground">Last inbound message</p>
            <p className="mt-0.5 font-medium">
              {channel.last_inbound_at ? formatDateTime(channel.last_inbound_at, timezone) : "Never"}
            </p>
          </div>
          <div>
            <p className="text-xs uppercase tracking-wide text-muted-foreground">Last delivered send</p>
            <p className="mt-0.5 font-medium">
              {channel.last_outbound_at ? formatDateTime(channel.last_outbound_at, timezone) : "Never"}
            </p>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Webhook configuration</CardTitle>
          <CardDescription>
            In the Meta app dashboard open WhatsApp → Configuration and set both values. Use the
            tenant URL for the strongest isolation; the shared URL works for a single app.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <div>
            <p className="text-xs uppercase tracking-wide text-muted-foreground">Callback URL (shared)</p>
            <code className="mt-1 block rounded bg-muted px-2 py-1 break-all">{channel.webhook_url}</code>
          </div>
          <div>
            <p className="text-xs uppercase tracking-wide text-muted-foreground">
              Callback URL (this business)
            </p>
            <code className="mt-1 block rounded bg-muted px-2 py-1 break-all">
              {channel.tenant_webhook_url}
            </code>
          </div>
          <p className="text-muted-foreground">
            Meta signs every webhook with the app secret. Configure the same Meta app secret below so
            only payloads signed by Meta reach this business. In the Meta configuration also
            subscribe to the <span className="font-mono">messages</span> and{" "}
            <span className="font-mono">message_template_status_update</span> fields.
          </p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Meta credentials</CardTitle>
          <CardDescription>
            Paste values from Meta for Developers → your app → WhatsApp → API Setup. Phone
            Number ID and WABA ID are numeric; leave a secret field blank to keep its current value.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form action={saveAction} className="space-y-4">
            <input type="hidden" name="businessId" value={businessId} />
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="phone_number_id">Phone number ID</Label>
                <Input
                  id="phone_number_id"
                  name="phone_number_id"
                  defaultValue={channel.phone_number_id}
                  placeholder="123456789012345"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  title="Digits only - the numeric Phone Number ID from Meta"
                  autoComplete="off"
                  required
                />
                <p className="text-xs text-muted-foreground">
                  Numeric ID of the sending number (Meta → WhatsApp → API Setup).
                </p>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="wa_waba_id">WhatsApp Business Account ID (WABA)</Label>
                <Input
                  id="wa_waba_id"
                  name="wa_waba_id"
                  defaultValue={channel.wa_waba_id ?? ""}
                  placeholder="123456789012345"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  title="Digits only - the WhatsApp Business Account ID from Meta"
                  autoComplete="off"
                />
                <p className="text-xs text-muted-foreground">
                  Numeric WABA ID. Needed for template sync and for subscribing the app.
                </p>
                <label className="flex items-center gap-2 text-xs text-muted-foreground">
                  <input
                    type="checkbox"
                    name="clear_waba_id"
                    className="h-3.5 w-3.5"
                    defaultChecked={false}
                  />
                  Clear the stored WABA ID
                </label>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="wa_token">WhatsApp access token</Label>
                <Input
                  id="wa_token"
                  name="wa_token"
                  type="password"
                  placeholder={
                    channel.token_configured
                      ? `Configured ${channel.token_hint ?? ""} - leave blank to keep`
                      : "Permanent System User token"
                  }
                  autoComplete="new-password"
                />
                <p className="text-xs text-muted-foreground">
                  Use a permanent System User token with whatsapp_business_messaging and
                  whatsapp_business_management. The token shown in API Setup expires in 24 hours.
                </p>
                <label className="flex items-center gap-2 text-xs text-muted-foreground">
                  <input
                    type="checkbox"
                    name="clear_wa_token"
                    className="h-3.5 w-3.5"
                    checked={clear.token}
                    onChange={(event) =>
                      setClear((current) => ({ ...current, token: event.target.checked }))
                    }
                  />
                  Clear the stored access token (fall back to platform token)
                </label>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="app_secret">Meta app secret</Label>
                <Input
                  id="app_secret"
                  name="app_secret"
                  type="password"
                  placeholder={
                    channel.app_secret_configured
                      ? "Configured — leave blank to keep"
                      : "Used to verify webhook signatures"
                  }
                  autoComplete="new-password"
                />
                <p className="text-xs text-muted-foreground">
                  Meta app → App settings → Basic → App secret. Verifies that webhook payloads
                  really come from Meta.
                </p>
                <label className="flex items-center gap-2 text-xs text-muted-foreground">
                  <input
                    type="checkbox"
                    name="clear_app_secret"
                    className="h-3.5 w-3.5"
                    checked={clear.secret}
                    onChange={(event) =>
                      setClear((current) => ({ ...current, secret: event.target.checked }))
                    }
                  />
                  Clear the stored app secret
                </label>
              </div>
              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="webhook_verify_token">Webhook verify token (optional)</Label>
                <Input
                  id="webhook_verify_token"
                  name="webhook_verify_token"
                  type="password"
                  placeholder={
                    channel.webhook_verify_token_configured
                      ? `Configured ${channel.webhook_verify_token_hint ?? ""} — leave blank to keep`
                      : "Defaults to the platform VERIFY_TOKEN"
                  }
                  autoComplete="new-password"
                />
                <p className="text-xs text-muted-foreground">
                  Must match the verify token entered in Meta → WhatsApp → Configuration. Leave
                  blank to use the platform token.
                </p>
                <label className="flex items-center gap-2 text-xs text-muted-foreground">
                  <input
                    type="checkbox"
                    name="clear_webhook_verify_token"
                    className="h-3.5 w-3.5"
                    checked={clear.verify}
                    onChange={(event) =>
                      setClear((current) => ({ ...current, verify: event.target.checked }))
                    }
                  />
                  Clear the stored verify token
                </label>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <Button type="submit" disabled={saving}>
                {saving ? "Saving…" : "Save channel"}
              </Button>
              <span className="text-xs text-muted-foreground">
                Secrets are encrypted with AES-256-GCM before being stored.
              </span>
            </div>
            <StateMessage state={saveState} />
          </form>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Verify with Meta</CardTitle>
          <CardDescription>
            Test reads the phone number and WABA from Graph API using the stored token. Subscribe
            attaches the platform app to the WABA so webhooks and template status updates arrive.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap gap-3">
            <form action={testAction}>
              <input type="hidden" name="businessId" value={businessId} />
              <Button type="submit" variant="outline" disabled={testing || !channel.token_configured}>
                {testing ? "Testing…" : "Test connection"}
              </Button>
            </form>
            <form action={subscribeAction}>
              <input type="hidden" name="businessId" value={businessId} />
              <Button
                type="submit"
                variant="outline"
                disabled={subscribing || !channel.wa_waba_id || !channel.token_configured}
              >
                {subscribing ? "Subscribing…" : "Subscribe app to WABA"}
              </Button>
            </form>
          </div>
          <StateMessage state={testState} />
          {testState.ok && testState.test?.phone ? (
            <div className="grid gap-3 rounded-md border p-3 text-sm sm:grid-cols-3">
              <div>
                <p className="text-xs uppercase tracking-wide text-muted-foreground">Verified name</p>
                <p className="mt-0.5 font-medium">{testState.test.phone.verified_name || "—"}</p>
              </div>
              <div>
                <p className="text-xs uppercase tracking-wide text-muted-foreground">Display number</p>
                <p className="mt-0.5 font-medium">{testState.test.phone.display_phone_number || "—"}</p>
              </div>
              <div>
                <p className="text-xs uppercase tracking-wide text-muted-foreground">Quality rating</p>
                <p className="mt-0.5 font-medium">{testState.test.phone.quality_rating || "—"}</p>
              </div>
              {testState.test.waba?.error ? (
                <p className="text-xs text-destructive sm:col-span-3">
                  WABA check failed: {testState.test.waba.error}
                </p>
              ) : testState.test.waba ? (
                <p className="text-xs text-muted-foreground sm:col-span-3">
                  WABA: {testState.test.waba.name || "—"}
                  {testState.test.waba.account_review_status
                    ? ` · review status: ${testState.test.waba.account_review_status}`
                    : ""}
                </p>
              ) : null}
            </div>
          ) : null}
          <StateMessage state={subscribeState} />
        </CardContent>
      </Card>
    </div>
  );
}
