import type { Metadata } from "next";
import Link from "next/link";

import { SignupForm } from "@/components/signup-form";
import { Alert } from "@/components/ui/alert";
import { getInvitation } from "@/lib/data";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Create account",
};

interface PageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export default async function SignupPage({ searchParams }: PageProps) {
  const params = await searchParams;
  const invite = first(params.invite)?.trim() || undefined;
  const invitation = invite ? await getInvitation(invite) : null;

  return (
    <main className="flex min-h-screen items-center justify-center px-4 py-10">
      <div className="w-full max-w-sm space-y-6">
        <div className="space-y-2 text-center">
          <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-xl bg-emerald-600 text-xl">
            <span role="img" aria-label="WhatsApp">
              💬
            </span>
          </div>
          <h1 className="text-xl font-semibold tracking-tight">
            {invite ? "Join your team" : "Start your booking bot"}
          </h1>
          <p className="text-sm text-muted-foreground">
            {invite
              ? "Create your account to access the dashboard."
              : "Create an account and your first business in one step."}
          </p>
        </div>

        {invite && !invitation ? (
          <Alert variant="warning" title="Invitation unavailable">
            This invitation is invalid or has expired. Ask an owner to invite you again.
          </Alert>
        ) : null}

        <div className="rounded-lg border bg-card p-6 shadow-sm">
          <SignupForm
            invite={invitation ? invite : undefined}
            invitedEmail={invitation?.email}
            businessName={invitation?.business_name}
          />
        </div>

        <p className="text-center text-xs text-muted-foreground">
          Already have an account?{" "}
          <Link href="/login" className="underline underline-offset-2">
            Sign in
          </Link>
          {" "}·{" "}
          <Link href="/pricing" className="underline underline-offset-2">
            Plans & pricing
          </Link>
        </p>

        <p className="text-center text-xs text-muted-foreground">
          By creating an account you agree to our{" "}
          <Link href="/terms" className="underline underline-offset-2">
            Terms of Service
          </Link>{" "}
          and{" "}
          <Link href="/privacy" className="underline underline-offset-2">
            Privacy Policy
          </Link>
          .
        </p>
      </div>
    </main>
  );
}
