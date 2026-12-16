import type { Metadata } from "next";
import Link from "next/link";

import { RequestResetForm, ResetPasswordForm } from "@/components/reset-forms";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Reset password",
};

interface PageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export default async function ResetPage({ searchParams }: PageProps) {
  const params = await searchParams;
  const token = first(params.token)?.trim();

  return (
    <main className="flex min-h-screen items-center justify-center px-4 py-10">
      <div className="w-full max-w-sm space-y-6">
        <div className="space-y-2 text-center">
          <h1 className="text-xl font-semibold tracking-tight">
            {token ? "Choose a new password" : "Reset your password"}
          </h1>
          <p className="text-sm text-muted-foreground">
            {token
              ? "This link can be used once and expires in 30 minutes."
              : "We will email you a link if the address has an account."}
          </p>
        </div>

        <div className="rounded-lg border bg-card p-6 shadow-sm">
          {token ? <ResetPasswordForm token={token} /> : <RequestResetForm />}
        </div>

        <p className="text-center text-xs text-muted-foreground">
          <Link href="/login" className="underline underline-offset-2">
            Back to sign in
          </Link>
        </p>
      </div>
    </main>
  );
}
