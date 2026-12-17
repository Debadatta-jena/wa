"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import * as React from "react";

import { selectBusinessAction } from "@/actions/session";
import { HealthDot } from "@/components/health-dot";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import {
  CalendarIcon,
  ChatIcon,
  ClockIcon,
  CloseIcon,
  ContactsIcon,
  MegaphoneIcon,
  MenuIcon,
  OutboxIcon,
  OverviewIcon,
  SettingsIcon,
} from "@/components/shell/icons";

interface NavItem {
  href: string;
  label: string;
  icon: React.ComponentType<React.SVGProps<SVGSVGElement>>;
  ownerOnly?: boolean;
  /** SaaS operator pages, gated by PLATFORM_ADMIN_EMAILS, not by tenant role. */
  platformOnly?: boolean;
}

const NAV_ITEMS: NavItem[] = [
  { href: "/", label: "Overview", icon: OverviewIcon },
  { href: "/conversations", label: "Conversations", icon: ChatIcon },
  { href: "/canned", label: "Canned replies", icon: ChatIcon },
  { href: "/bookings", label: "Bookings", icon: CalendarIcon },
  { href: "/schedule", label: "Schedule", icon: ClockIcon },
  { href: "/contacts", label: "Contacts", icon: ContactsIcon },
  { href: "/knowledge", label: "Knowledge", icon: ChatIcon, ownerOnly: true },
  { href: "/flows", label: "Flows", icon: ChatIcon, ownerOnly: true },
  { href: "/templates", label: "Templates", icon: OutboxIcon, ownerOnly: true },
  { href: "/broadcasts", label: "Broadcasts", icon: MegaphoneIcon, ownerOnly: true },
  { href: "/outbox", label: "Outbox", icon: OutboxIcon },
  { href: "/staff", label: "Staff", icon: ContactsIcon, ownerOnly: true },
  { href: "/usage", label: "Usage & costs", icon: MegaphoneIcon, ownerOnly: true },
  { href: "/billing", label: "Billing", icon: MegaphoneIcon, ownerOnly: true },
  { href: "/audit", label: "Audit log", icon: OutboxIcon, ownerOnly: true },
  { href: "/settings", label: "Settings", icon: SettingsIcon },
  { href: "/platform", label: "Platform", icon: OverviewIcon, platformOnly: true },
];

function isActive(pathname: string, href: string): boolean {
  if (href === "/") return pathname === "/";
  return pathname === href || pathname.startsWith(`${href}/`);
}

function NavLinks({
  role,
  platformAdmin,
  onNavigate,
}: {
  role: string | null;
  platformAdmin: boolean;
  onNavigate?: () => void;
}) {
  const pathname = usePathname();
  const owner = role === "owner";
  return (
    <nav aria-label="Main" className="space-y-1">
      {NAV_ITEMS.filter(
        (item) => (!item.ownerOnly || owner) && (!item.platformOnly || platformAdmin),
      ).map((item) => {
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
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              active
                ? "bg-sidebar-accent text-foreground"
                : "text-muted-foreground hover:bg-sidebar-accent hover:text-foreground",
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

interface AppShellProps {
  businessName: string;
  businessSubtitle: string;
  offline: boolean;
  businesses: Array<{ id: number; name: string }>;
  currentBusinessId: number | null;
  role: string | null;
  platformAdmin: boolean;
  userEmail: string;
  chatPath: string;
  children: React.ReactNode;
}

export function AppShell({
  businessName,
  businessSubtitle,
  offline,
  businesses,
  currentBusinessId,
  role,
  platformAdmin,
  userEmail,
  chatPath,
  children,
}: AppShellProps) {
  const [mobileOpen, setMobileOpen] = React.useState(false);
  const pathname = usePathname();

  React.useEffect(() => {
    setMobileOpen(false);
  }, [pathname]);

  const switcher =
    businesses.length > 1 ? (
      <form action={selectBusinessAction} className="hidden items-center gap-1 md:flex">
        <label htmlFor="business-switcher" className="sr-only">
          Business
        </label>
        <select
          id="business-switcher"
          name="businessId"
          defaultValue={currentBusinessId ?? businesses[0]?.id}
          className="h-8 max-w-[12rem] rounded-md border bg-background px-2 text-xs"
        >
          {businesses.map((business) => (
            <option key={business.id} value={business.id}>
              {business.name}
            </option>
          ))}
        </select>
        <Button type="submit" variant="ghost" size="sm">
          Switch
        </Button>
      </form>
    ) : null;

  return (
    <div className="min-h-screen bg-background md:grid md:grid-cols-[15rem_minmax(0,1fr)]">
      <aside className="hidden border-r bg-sidebar text-sidebar-foreground md:flex md:h-screen md:flex-col md:sticky md:top-0">
        <div className="flex h-14 items-center gap-2 border-b px-4">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-600 text-sm">
            <span role="img" aria-label="WhatsApp">
              💬
            </span>
          </div>
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold">Booking Bot</p>
            <p className="truncate text-[11px] text-muted-foreground">Staff dashboard</p>
          </div>
        </div>
        <div className="flex-1 overflow-y-auto p-3">
          <NavLinks role={role} platformAdmin={platformAdmin} />
          <div className="mt-4 border-t border-sidebar-border/60 pt-3">
            <p className="px-3 pb-1.5 text-[10.5px] font-semibold uppercase tracking-[0.08em] text-muted-foreground/70">
              Customer facing
            </p>
            <a
              href={chatPath}
              target="_blank"
              rel="noreferrer"
              title="Opens the customer chat window in a new tab"
              className="group flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <ChatIcon className="h-4 w-4 shrink-0" />
              Chat window
              <svg
                viewBox="0 0 24 24"
                width="13"
                height="13"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                aria-hidden="true"
                className="ml-auto opacity-60 transition-opacity group-hover:opacity-100"
              >
                <path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </a>
          </div>
        </div>
        <div className="border-t p-3">
          <p className="truncate text-[11px] font-medium">{userEmail}</p>
          <p className="text-[11px] leading-relaxed text-muted-foreground">
            {role ? `${role} · ` : ""}Data is read from the booking API server-side.
          </p>
        </div>
      </aside>

      <div className="flex min-h-screen min-w-0 flex-col">
        <header className="sticky top-0 z-30 flex h-14 items-center gap-2 border-b bg-background/85 px-3 backdrop-blur sm:px-5">
          <Button
            variant="ghost"
            size="icon"
            className="md:hidden"
            aria-label={mobileOpen ? "Close navigation" : "Open navigation"}
            aria-expanded={mobileOpen}
            aria-controls="mobile-nav"
            onClick={() => setMobileOpen((open) => !open)}
          >
            {mobileOpen ? <CloseIcon /> : <MenuIcon />}
          </Button>

          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-semibold leading-5">{businessName}</p>
            <p className="truncate text-[11px] leading-4 text-muted-foreground">{businessSubtitle}</p>
          </div>

          {switcher}

          {offline ? (
            <span
              title="The booking API is unreachable. Showing empty states."
              className="inline-flex items-center rounded-full border border-amber-300 bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-900 dark:border-amber-800 dark:bg-amber-950/60 dark:text-amber-200"
            >
              offline
            </span>
          ) : null}

          <HealthDot />

          <form action="/logout" method="post" className="hidden sm:block">
            <Button type="submit" variant="outline" size="sm">
              Sign out
            </Button>
          </form>
        </header>

        {mobileOpen ? (
          <div id="mobile-nav" className="border-b bg-sidebar p-3 md:hidden">
            <NavLinks role={role} platformAdmin={platformAdmin} onNavigate={() => setMobileOpen(false)} />
            <form action="/logout" method="post" className="mt-3 border-t pt-3">
              <Button type="submit" variant="outline" size="sm" className="w-full">
                Sign out
              </Button>
            </form>
          </div>
        ) : null}

        <main className="flex-1 px-3 py-5 sm:px-6 sm:py-6 lg:px-8">
          <div className="mx-auto w-full max-w-6xl">{children}</div>
        </main>
      </div>
    </div>
  );
}
