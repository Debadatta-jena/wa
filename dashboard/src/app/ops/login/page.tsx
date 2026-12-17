import type { Metadata } from "next";

import { OpsLoginForm } from "@/components/ops-login-form";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Operator sign in",
};

interface PageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export default async function OpsLoginPage({ searchParams }: PageProps) {
  const params = await searchParams;
  const next = first(params.next);

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-950 px-4 py-10 text-slate-100">
      <div className="w-full max-w-sm space-y-6">
        <div className="space-y-2 text-center">
          <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-xl bg-emerald-500 text-xl text-slate-950">
            <span aria-hidden="true">◈</span>
          </div>
          <h1 className="text-xl font-semibold tracking-tight">Platform console</h1>
          <p className="text-sm text-slate-400">
            Operator access only. Tenant accounts sign in on the business dashboard.
          </p>
        </div>

        <div className="rounded-lg border border-slate-800 bg-slate-900 p-6 shadow-xl">
          <OpsLoginForm next={next} />
        </div>

        <p className="text-center text-xs text-slate-500">
          Access is limited to addresses configured in{" "}
          <span className="font-mono">PLATFORM_ADMIN_EMAILS</span>.
        </p>
      </div>
    </main>
  );
}
