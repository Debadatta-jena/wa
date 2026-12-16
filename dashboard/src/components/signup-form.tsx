"use client";

import * as React from "react";
import { useActionState } from "react";

import { signupAction, type SignupState } from "@/app/signup/actions";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

const initialState: SignupState = {};

interface SignupFormProps {
  /** Present when the visitor arrived from a staff invitation. */
  invite?: string;
  invitedEmail?: string;
  businessName?: string;
}

export function SignupForm({ invite, invitedEmail, businessName }: SignupFormProps) {
  const [state, formAction, pending] = useActionState(signupAction, initialState);

  return (
    <form action={formAction} className="space-y-4">
      {state.error ? <Alert variant="error">{state.error}</Alert> : null}
      {invite ? <input type="hidden" name="invite" value={invite} /> : null}

      {invite ? (
        <>
          <div className="space-y-2">
            <Label htmlFor="email">Email</Label>
            <Input id="email" name="email" type="email" value={invitedEmail ?? ""} readOnly disabled />
          </div>
          {businessName ? (
            <p className="text-sm text-muted-foreground">
              You are joining <span className="font-medium text-foreground">{businessName}</span>.
            </p>
          ) : null}
        </>
      ) : (
        <>
          <div className="space-y-2">
            <Label htmlFor="business_name">Business name</Label>
            <Input
              id="business_name"
              name="business_name"
              required
              maxLength={120}
              placeholder="Glow Studio"
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="email">Email</Label>
            <Input
              id="email"
              name="email"
              type="email"
              autoComplete="email"
              required
              placeholder="owner@salon.com"
            />
          </div>
        </>
      )}

      <div className="space-y-2">
        <Label htmlFor="name">Your name</Label>
        <Input id="name" name="name" autoComplete="name" maxLength={120} placeholder="Priya" />
      </div>

      <div className="space-y-2">
        <Label htmlFor="password">Password</Label>
        <Input
          id="password"
          name="password"
          type="password"
          autoComplete="new-password"
          required
          minLength={8}
        />
        <p className="text-xs text-muted-foreground">At least 8 characters.</p>
      </div>

      <Button type="submit" className="w-full" disabled={pending}>
        {pending ? "Creating…" : invite ? "Join the team" : "Create account"}
      </Button>
    </form>
  );
}
