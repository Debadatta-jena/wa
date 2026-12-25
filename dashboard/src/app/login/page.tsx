import type { Metadata } from "next";
import Link from "next/link";

import { LoginForm } from "@/components/login-form";
import { ThemeToggle } from "@/components/theme-toggle";
import { Alert } from "@/components/ui/alert";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Sign in",
};

interface PageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export default async function LoginPage({ searchParams }: PageProps) {
  const params = await searchParams;
  const next = first(params.next);
  const reset = first(params.reset);

  return (
    <main className="flex min-h-screen items-center justify-center px-4 py-10">
      <ThemeToggle className="fixed right-4 top-4" />
      <div className="w-full max-w-sm space-y-6">
        <div className="space-y-2 text-center">
          <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-xl bg-emerald-600 text-xl">
            <span role="img" aria-label="WhatsApp">
              💬
            </span>
          </div>
          <h1 className="text-xl font-semibold tracking-tight">Booking dashboard</h1>
          <p className="text-sm text-muted-foreground">
            Sign in to manage conversations, bookings and settings.
          </p>
        </div>

        {reset ? (
          <Alert variant="success">Your password was updated. Sign in with the new one.</Alert>
        ) : null}

        <div className="rounded-lg border bg-card p-6 shadow-sm">
          <LoginForm next={next} />
          <div className="mt-4 flex items-center justify-between text-xs text-muted-foreground">
            <Link href="/login/reset" className="underline underline-offset-2">
              Forgot password?
            </Link>
            <Link href="/signup" className="underline underline-offset-2">
              Create an account
            </Link>
          </div>
          <p className="mt-3 border-t pt-3 text-center text-xs text-muted-foreground">
            Want to see what customers get?{" "}
            <Link href="/demo" className="underline underline-offset-2">
              Open the chat demo
            </Link>{" "}
            or{" "}
            <Link href="/pricing" className="underline underline-offset-2">
              see the plans
            </Link>
            .
          </p>
        </div>

        <p className="text-center text-xs text-muted-foreground">
          Staff-only. The dashboard talks to your booking API server-side.
        </p>

        <p className="text-center text-xs text-muted-foreground">
          <Link href="/terms" className="underline underline-offset-2">
            Terms
          </Link>{" "}
          ·{" "}
          <Link href="/privacy" className="underline underline-offset-2">
            Privacy
          </Link>{" "}
          ·{" "}
          <Link href="/refund" className="underline underline-offset-2">
            Refunds
          </Link>
        </p>
      </div>
    </main>
  );
}
