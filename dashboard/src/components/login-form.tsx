"use client";

import * as React from "react";
import { useActionState } from "react";

import { loginAction, type LoginState } from "@/app/login/actions";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

const initialState: LoginState = {};

export function LoginForm() {
  const [state, formAction, pending] = useActionState(loginAction, initialState);

  return (
    <form action={formAction} className="space-y-4">
      {state.error ? <Alert variant="error">{state.error}</Alert> : null}

      <div className="space-y-2">
        <Label htmlFor="admin-key">Admin key</Label>
        <Input
          id="admin-key"
          name="key"
          type="password"
          autoComplete="current-password"
          autoFocus
          required
          placeholder="x-api-key value"
          aria-describedby="admin-key-help"
        />
        <p id="admin-key-help" className="text-xs text-muted-foreground">
          The key is sent to this dashboard&apos;s server only, verified against the API, and never
          stored in your browser. Your session lasts 12 hours.
        </p>
      </div>

      <Button type="submit" className="w-full" disabled={pending}>
        {pending ? "Signing in…" : "Sign in"}
      </Button>
    </form>
  );
}
