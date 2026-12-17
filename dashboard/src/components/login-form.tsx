"use client";

import * as React from "react";
import Link from "next/link";
import { useActionState } from "react";

import { loginAction, type LoginState } from "@/app/login/actions";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

const initialState: LoginState = {};

export function LoginForm({ next }: { next?: string }) {
  const [state, formAction, pending] = useActionState(loginAction, initialState);
  const mfa = state.stage === "mfa";

  if (mfa) {
    return (
      <form action={formAction} className="space-y-4">
        {state.error ? <Alert variant="error">{state.error}</Alert> : null}
        <input type="hidden" name="intent" value="verify" />
        <input type="hidden" name="challenge" value={state.challenge ?? ""} />
        {next ?? state.next ? <input type="hidden" name="next" value={state.next ?? next} /> : null}

        <div className="space-y-2">
          <p className="text-sm text-muted-foreground">
            Two-factor authentication is enabled. Enter the 6-digit code from your authenticator
            app, or use one of your recovery codes.
          </p>
          <Label htmlFor="code">Authentication code</Label>
          <Input
            id="code"
            name="code"
            type="text"
            inputMode="text"
            autoComplete="one-time-code"
            autoFocus
            required
            maxLength={32}
            placeholder="123456 or ABCD-EFGH-..."
          />
        </div>

        <Button type="submit" className="w-full" disabled={pending}>
          {pending ? "Verifying..." : "Verify and sign in"}
        </Button>
        <div className="text-center text-xs text-muted-foreground">
          <Link href={`/login${next ? `?next=${encodeURIComponent(next)}` : ""}`} className="underline underline-offset-2">
            Use a different account
          </Link>
        </div>
      </form>
    );
  }

  return (
    <form action={formAction} className="space-y-4">
      {state.error ? <Alert variant="error">{state.error}</Alert> : null}
      {next || state.next ? <input type="hidden" name="next" value={state.next ?? next} /> : null}

      <div className="space-y-2">
        <Label htmlFor="email">Email</Label>
        <Input
          id="email"
          name="email"
          type="email"
          autoComplete="email"
          autoFocus
          required
          placeholder="owner@salon.com"
        />
      </div>

      <div className="space-y-2">
        <Label htmlFor="password">Password</Label>
        <Input
          id="password"
          name="password"
          type="password"
          autoComplete="current-password"
          required
          minLength={8}
        />
      </div>

      <Button type="submit" className="w-full" disabled={pending}>
        {pending ? "Signing in..." : "Sign in"}
      </Button>
    </form>
  );
}
