import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { LoginForm } from "@/components/login-form";
import { isAuthenticated } from "@/lib/auth";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Sign in",
};

export default async function LoginPage() {
  if (await isAuthenticated()) {
    redirect("/");
  }

  return (
    <main className="flex min-h-screen items-center justify-center px-4 py-10">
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

        <div className="rounded-lg border bg-card p-6 shadow-sm">
          <LoginForm />
        </div>

        <p className="text-center text-xs text-muted-foreground">
          Staff-only. The dashboard talks to your booking API server-side.
        </p>
      </div>
    </main>
  );
}
