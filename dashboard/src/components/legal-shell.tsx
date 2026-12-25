import Link from "next/link";
import type { ReactNode } from "react";

import { LEGAL_LAST_UPDATED, legalIdentity } from "@/lib/legal";

const LEGAL_LINKS = [
  { href: "/terms", label: "Terms of Service" },
  { href: "/privacy", label: "Privacy Policy" },
  { href: "/refund", label: "Refund Policy" },
];

/** Shared frame for the public legal pages (no authentication required). */
export function LegalShell({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  const legal = legalIdentity();
  return (
    <div className="min-h-screen bg-background">
      <header className="border-b bg-card">
        <div className="mx-auto flex max-w-3xl flex-wrap items-center justify-between gap-3 px-4 py-4">
          <Link href="/" className="text-sm font-semibold">
            WhatsApp Booking Dashboard
          </Link>
          <nav className="flex items-center gap-4 text-sm text-muted-foreground">
            <Link href="/pricing" className="underline underline-offset-2">
              Pricing
            </Link>
            <Link href="/login" className="underline underline-offset-2">
              Sign in
            </Link>
          </nav>
        </div>
      </header>

      <main className="mx-auto max-w-3xl px-4 py-10">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Legal</p>
        <h1 className="mt-1 text-3xl font-semibold tracking-tight">{title}</h1>
        <p className="mt-2 text-xs text-muted-foreground">Last updated: {LEGAL_LAST_UPDATED}</p>

        <div className="mt-8 space-y-8 text-sm leading-6 text-foreground">{children}</div>

        <footer className="mt-12 border-t pt-6 text-xs text-muted-foreground">
          <nav className="flex flex-wrap gap-x-5 gap-y-2">
            {LEGAL_LINKS.map((link) => (
              <Link key={link.href} href={link.href} className="underline underline-offset-2">
                {link.label}
              </Link>
            ))}
            <Link href="/pricing" className="underline underline-offset-2">
              Plans &amp; pricing
            </Link>
          </nav>
          <p className="mt-3">
            {legal.entity}
            {legal.address ? `, ${legal.address}` : ""}
            {legal.contactEmail ? (
              <>
                {" · "}
                <a href={`mailto:${legal.contactEmail}`} className="underline underline-offset-2">
                  {legal.contactEmail}
                </a>
              </>
            ) : null}
          </p>
        </footer>
      </main>
    </div>
  );
}

/** Section heading used inside the legal pages. */
export function LegalSection({ id, title, children }: { id?: string; title: string; children: ReactNode }) {
  return (
    <section id={id} className="space-y-2">
      <h2 className="text-base font-semibold tracking-tight">{title}</h2>
      {children}
    </section>
  );
}

export function LegalList({ children }: { children: ReactNode }) {
  return <ul className="list-disc space-y-1 pl-5">{children}</ul>;
}
