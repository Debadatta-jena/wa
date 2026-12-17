"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import * as React from "react";

import { opsLogoutAction } from "@/app/ops/login/actions";
import { ThemeToggle } from "@/components/theme-toggle";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import {
  ChatIcon,
  ContactsIcon,
  MegaphoneIcon,
  OutboxIcon,
  OverviewIcon,
} from "@/components/shell/icons";

interface OpsNavItem {
  href: string;
  label: string;
  icon: React.ComponentType<React.SVGProps<SVGSVGElement>>;
}

const NAV_ITEMS: OpsNavItem[] = [
  { href: "/ops", label: "Overview", icon: OverviewIcon },
  { href: "/ops/tenants", label: "Tenants", icon: ContactsIcon },
  { href: "/ops/accounts", label: "Accounts", icon: ChatIcon },
  { href: "/ops/billing", label: "Billing", icon: MegaphoneIcon },
  { href: "/ops/health", label: "System health", icon: OutboxIcon },
];

function isActive(pathname: string, href: string): boolean {
  if (href === "/ops") return pathname === "/ops";
  return pathname === href || pathname.startsWith(`${href}/`);
}

function NavLinks({ onNavigate }: { onNavigate?: () => void }) {
  const pathname = usePathname();
  return (
    <nav aria-label="Platform" className="space-y-1">
      {NAV_ITEMS.map((item) => {
        const active = isActive(pathname, item.href);
        const Icon = item.icon;
        return (
          <Link
            key={item.href}
            href={item.href}
            onClick={onNavigate}
            aria-current={active ? "page" : undefined}
            className={cn(
              "flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium transition-colors",
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500",
              active
                ? "bg-slate-800 text-white"
                : "text-slate-400 hover:bg-slate-900 hover:text-slate-100",
            )}
          >
            <Icon className="h-4 w-4 shrink-0" />
            {item.label}
          </Link>
        );
      })}
    </nav>
  );
}

interface OpsShellProps {
  email: string;
  children: React.ReactNode;
}

/**
 * Operator console chrome: intentionally different from the tenant dashboard
 * (dark console, no business switcher, no customer-facing links).
 */
export function OpsShell({ email, children }: OpsShellProps) {
  return (
    <div className="min-h-screen bg-background md:flex">
      <aside className="hidden w-64 shrink-0 flex-col border-r border-slate-800 bg-slate-950 p-3 text-slate-100 md:flex">
        <div className="flex items-center gap-3 px-2 py-3">
          <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-emerald-500 text-lg text-slate-950">
            ◈
          </span>
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold">Platform console</p>
            <p className="truncate text-[11px] text-slate-500">SaaS operator</p>
          </div>
        </div>
        <div className="mt-3 flex-1">
          <NavLinks />
        </div>
        <div className="space-y-2 border-t border-slate-800 pt-3">
          <Link
            href="/"
            className="block rounded-md px-3 py-2 text-xs text-slate-400 hover:bg-slate-900 hover:text-slate-100"
          >
            → Tenant dashboard
          </Link>
          <p className="truncate px-3 text-[11px] text-slate-500" title={email}>
            {email}
          </p>
          <ThemeToggle className="w-full justify-start border-slate-800 text-slate-400 hover:bg-slate-900 hover:text-slate-100" />
          <form action={opsLogoutAction}>
            <Button
              type="submit"
              variant="ghost"
              size="sm"
              className="w-full justify-start text-slate-400 hover:bg-slate-900 hover:text-slate-100"
            >
              Sign out
            </Button>
          </form>
        </div>
      </aside>

      <div className="min-w-0 flex-1">
        <header className="flex flex-wrap items-center justify-between gap-3 border-b bg-slate-950 px-4 py-3 text-slate-100 md:hidden">
          <div className="flex items-center gap-2">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-500 text-slate-950">
              ◈
            </span>
            <span className="text-sm font-semibold">Platform console</span>
          </div>
          <div className="flex items-center gap-1">
            <ThemeToggle className="border-slate-800 text-slate-400 hover:bg-slate-900 hover:text-slate-100" />
            <form action={opsLogoutAction}>
              <Button type="submit" variant="ghost" size="sm" className="text-slate-300 hover:text-white">
                Sign out
              </Button>
            </form>
          </div>
          <div className="w-full overflow-x-auto pb-1">
            <div className="flex min-w-max gap-1">
              <NavLinks />
            </div>
          </div>
        </header>

        <main className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6">{children}</main>
      </div>
    </div>
  );
}
