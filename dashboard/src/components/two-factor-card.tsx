"use client";

import * as React from "react";
import { useActionState } from "react";

import { twoFactorAction, type TwoFactorState } from "@/actions/two-factor";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { TwoFactorStatus } from "@/lib/types";

const initialState: TwoFactorState = {};

export function TwoFactorCard({ status }: { status: TwoFactorStatus }) {
  const [state, formAction, pending] = useActionState(twoFactorAction, initialState);
  const codes = state.recovery_codes ?? [];

  return (
    <Card className="mt-6">
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          Two-factor authentication
          {status.enabled ? <Badge variant="success">Enabled</Badge> : <Badge>Off</Badge>}
        </CardTitle>
        <CardDescription>
          Require a 6-digit code from an authenticator app in addition to your password when
          signing in. Recovery codes let you get back in if you lose your device.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        {state.error ? <Alert variant="error">{state.error}</Alert> : null}
        {state.ok ? <Alert variant="success">{state.ok}</Alert> : null}

        {codes.length > 0 ? (
          <div className="space-y-2 rounded-md border bg-muted/40 p-4">
            <p className="font-medium">Recovery codes (shown once)</p>
            <p className="text-xs text-muted-foreground">
              Each code can be used once instead of an authenticator code. Store them offline. The
              code you just used is consumed - wait for your app&apos;s next 30-second code before
              signing in again.
            </p>
            <ul className="grid grid-cols-2 gap-1 font-mono text-xs sm:grid-cols-2">
              {codes.map((code) => (
                <li key={code} className="rounded bg-background px-2 py-1">
                  {code}
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {!status.enabled && state.step === "setup" && state.secret ? (
          <div className="space-y-4 rounded-md border p-4">
            <div className="space-y-1">
              <p className="font-medium">1. Add this account to your authenticator app</p>
              <p className="text-xs text-muted-foreground">
                Enter the setup key manually in Google Authenticator, 1Password, Authy or a
                compatible app (time-based, 6 digits, 30 seconds).
              </p>
              <code className="block break-all rounded bg-muted px-2 py-1.5 font-mono text-xs">
                {state.secret}
              </code>
              <p className="break-all text-xs text-muted-foreground">
                Or open this link on the device with the authenticator app:{" "}
                <span className="font-mono">{state.otpauth_url}</span>
              </p>
            </div>
            <form action={formAction} className="space-y-2">
              <input type="hidden" name="intent" value="enable" />
              <p className="font-medium">2. Confirm with a code</p>
              <Label htmlFor="enable-code">6-digit code</Label>
              <Input
                id="enable-code"
                name="code"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={8}
                required
                placeholder="123456"
              />
              <Button type="submit" disabled={pending}>
                {pending ? "Verifying..." : "Enable two-factor authentication"}
              </Button>
            </form>
          </div>
        ) : null}

        {!status.enabled && state.step !== "setup" ? (
          <form action={formAction}>
            <input type="hidden" name="intent" value="setup" />
            <Button type="submit" disabled={pending}>
              {pending ? "Starting..." : "Set up two-factor authentication"}
            </Button>
          </form>
        ) : null}

        {status.enabled ? (
          <div className="space-y-4">
            <p className="text-muted-foreground">
              {status.recovery_codes_remaining} recovery code
              {status.recovery_codes_remaining === 1 ? "" : "s"} remaining.
            </p>
            <form action={formAction} className="space-y-2 rounded-md border p-4">
              <input type="hidden" name="intent" value="regenerate" />
              <Label htmlFor="regen-code">Generate new recovery codes</Label>
              <p className="text-xs text-muted-foreground">
                Enter an authenticator code or a recovery code. Previous recovery codes stop working.
              </p>
              <Input
                id="regen-code"
                name="code"
                autoComplete="one-time-code"
                maxLength={32}
                required
                placeholder="123456 or recovery code"
              />
              <Button type="submit" variant="outline" disabled={pending}>
                Generate new recovery codes
              </Button>
            </form>
            <form action={formAction} className="space-y-2 rounded-md border border-destructive/30 p-4">
              <input type="hidden" name="intent" value="disable" />
              <Label htmlFor="disable-code">Disable two-factor authentication</Label>
              <p className="text-xs text-muted-foreground">
                Enter an authenticator code or a recovery code to turn 2FA off. Other sessions are
                signed out when 2FA is enabled or disabled.
              </p>
              <Input
                id="disable-code"
                name="code"
                autoComplete="one-time-code"
                maxLength={32}
                required
                placeholder="123456 or recovery code"
              />
              <Button type="submit" variant="outline" disabled={pending}>
                Disable two-factor authentication
              </Button>
            </form>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
