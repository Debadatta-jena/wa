import type { Metadata } from "next";
import Link from "next/link";

import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { apiGetCached } from "@/lib/api";
import type { PlanCatalogue, PublicPlan } from "@/lib/types";

/**
 * Public plan catalogue (before signup). Limits come from the API so this page
 * can never promise something the server does not enforce; prices are labels
 * configured next to the Stripe price ids.
 */
export const revalidate = 60;

export const metadata: Metadata = {
  title: "Plans & pricing",
  description: "WhatsApp booking and automation plans for appointment businesses.",
};

const ORDER = ["trial", "starter", "pro", "free"];

const DESCRIPTIONS: Record<string, string> = {
  trial: "Everything you need to try the bot for 14 days. No card required.",
  starter: "For a single location that wants WhatsApp bookings on autopilot.",
  pro: "For growing teams sending campaigns at higher volume.",
  free: "A small workspace to test the product on your own number.",
};

function priceLabel(plan: PublicPlan, trialDays: number): string {
  if (plan.id === "trial") return `Free for ${trialDays} days`;
  if (plan.id === "free") return "Free";
  return plan.price_label || "Contact us";
}

function limitLines(plan: PublicPlan): string[] {
  return [
    `${plan.limits.staff.toLocaleString()} team members`,
    `${plan.limits.contacts.toLocaleString()} contacts`,
    `${plan.limits.broadcasts_per_month.toLocaleString()} campaigns per month`,
  ];
}

export default async function PricingPage() {
  const result = await apiGetCached<PlanCatalogue>("/public/plans", 60);
  const catalogue = result.ok ? result.data : null;
  const plans = catalogue
    ? [...catalogue.plans].sort((a, b) => ORDER.indexOf(a.id) - ORDER.indexOf(b.id))
    : [];
  const trialDays = catalogue?.trial_days ?? 14;
  const salesEmail = process.env.SALES_EMAIL?.trim();

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-6xl flex-col px-4 py-10">
      <header className="mx-auto max-w-2xl text-center">
        <p className="text-sm font-medium text-emerald-600">WhatsApp automation</p>
        <h1 className="mt-2 text-3xl font-semibold tracking-tight">Simple plans that grow with you</h1>
        <p className="mt-3 text-sm text-muted-foreground">
          Start with a free trial, connect your own WhatsApp number and upgrade when you are
          ready. Your data always stays yours - downgrading never hides or deletes it.
        </p>
      </header>

      {plans.length ? (
        <div className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {plans.map((plan) => {
            const highlight = plan.id === "starter";
            return (
              <Card key={plan.id} className={highlight ? "border-emerald-500/60 shadow-md" : undefined}>
                <CardHeader>
                  <div className="flex items-center justify-between gap-2">
                    <CardTitle className="capitalize">{plan.name}</CardTitle>
                    {highlight ? <Badge variant="success">Popular</Badge> : null}
                  </div>
                  <p className="text-lg font-semibold">{priceLabel(plan, trialDays)}</p>
                  <CardDescription>{DESCRIPTIONS[plan.id] ?? ""}</CardDescription>
                </CardHeader>
                <CardContent>
                  <ul className="space-y-1.5 text-sm">
                    {limitLines(plan).map((line) => (
                      <li key={line} className="flex items-start gap-2">
                        <span aria-hidden="true" className="mt-0.5 text-emerald-600">
                          ✓
                        </span>
                        <span>{line}</span>
                      </li>
                    ))}
                    <li className="flex items-start gap-2">
                      <span aria-hidden="true" className="mt-0.5 text-emerald-600">
                        ✓
                      </span>
                      <span>Bot, team inbox and public chat page</span>
                    </li>
                  </ul>
                </CardContent>
                <CardFooter className="flex-col items-stretch gap-2">
                  <Link
                    href="/signup"
                    className={buttonVariants({ variant: highlight ? "default" : "outline" })}
                  >
                    {plan.id === "trial" ? "Start free trial" : plan.checkout ? "Start, then upgrade" : "Get started"}
                  </Link>
                  {plan.id !== "free" && salesEmail ? (
                    <a
                      href={`mailto:${salesEmail}?subject=${encodeURIComponent(`Plan question - ${plan.name}`)}`}
                      className="text-center text-xs text-muted-foreground underline underline-offset-2"
                    >
                      Talk to us
                    </a>
                  ) : null}
                </CardFooter>
              </Card>
            );
          })}
        </div>
      ) : (
        <Alert variant="warning" title="Plans are temporarily unavailable" className="mt-8">
          The API server could not be reached. You can still create an account and start a trial
          from the signup page.
        </Alert>
      )}

      <footer className="mt-auto flex flex-wrap items-center justify-center gap-x-6 gap-y-2 pt-10 text-sm text-muted-foreground">
        <Link href="/login" className="underline underline-offset-2">
          Sign in
        </Link>
        <Link href="/signup" className="underline underline-offset-2">
          Create an account
        </Link>
        <Link href="/demo" className="underline underline-offset-2">
          Try the chat demo
        </Link>
        <Link href="/terms" className="underline underline-offset-2">
          Terms
        </Link>
        <Link href="/privacy" className="underline underline-offset-2">
          Privacy
        </Link>
        <Link href="/refund" className="underline underline-offset-2">
          Refunds
        </Link>
        {salesEmail ? (
          <a href={`mailto:${salesEmail}`} className="underline underline-offset-2">
            {salesEmail}
          </a>
        ) : null}
      </footer>
    </main>
  );
}
