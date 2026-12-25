import type { Metadata } from "next";
import Link from "next/link";

import { LegalList, LegalSection, LegalShell } from "@/components/legal-shell";
import { legalIdentity } from "@/lib/legal";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Refund Policy",
  description: "Trials, subscription billing, cancellation and refunds for paid plans.",
};

export default function RefundPage() {
  const legal = legalIdentity();
  const contact = legal.contactEmail ? (
    <a href={`mailto:${legal.contactEmail}`} className="underline underline-offset-2">
      {legal.contactEmail}
    </a>
  ) : (
    "the contact address published on this site"
  );

  return (
    <LegalShell title="Refund Policy">
      <p>
        This Refund Policy explains how trials, subscriptions, cancellations and refunds work for
        paid plans on the WhatsApp booking and messaging platform operated by {legal.entity}. It
        forms part of our{" "}
        <Link href="/terms" className="underline underline-offset-2">Terms of Service</Link> and
        does not limit any statutory rights you may have under consumer law.
      </p>

      <LegalSection title="1. Free trial and free plan">
        <LegalList>
          <li>
            New accounts start with a free trial, and a free plan may also be available. No payment
            is required to start a trial, so nothing is charged and nothing needs to be refunded.
          </li>
          <li>
            If you do not want to continue on a paid plan, cancel before the trial ends (or simply
            do not start a paid subscription). Paid plans are only activated after you complete
            Stripe checkout yourself or agree to a plan change with us.
          </li>
        </LegalList>
      </LegalSection>

      <LegalSection title="2. Paid subscriptions and billing">
        <LegalList>
          <li>
            Paid plans (for example Starter and Pro) are billed in advance through Stripe at the
            interval shown at checkout, usually monthly, and renew automatically until cancelled.
          </li>
          <li>
            Each invoice shows the plan, period and any applicable taxes. The amount charged is the
            price shown at checkout for the plan you selected.
          </li>
          <li>
            If you start a paid plan during a trial or change plans mid-period, Stripe may prorate
            the charge or credit as shown before you confirm. Plan downgrades and upgrades take
            effect as described at checkout or in Stripe&apos;s customer portal.
          </li>
        </LegalList>
      </LegalSection>

      <LegalSection title="3. Cancellation">
        <LegalList>
          <li>
            You can cancel at any time from the Billing page in the dashboard, which opens
            Stripe&apos;s customer portal when a Stripe customer exists, or by contacting {contact}.
          </li>
          <li>
            Cancellation stops future renewals. Your paid plan remains active until the end of the
            billing period you have already paid for, after which the workspace moves to the free
            plan or restricted paid features. Your data stays readable and exportable.
          </li>
          <li>
            Cancelling is immediate for renewal purposes but does not by itself trigger a refund for
            the period already started.
          </li>
        </LegalList>
      </LegalSection>

      <LegalSection title="4. Refunds">
        <LegalList>
          <li>
            Because paid plans are billed in advance and you can cancel before each renewal, fees
            for a billing period are generally non-refundable once that period has started,
            including for partial months or periods where the workspace was not used.
          </li>
          <li>
            We will refund unused prepaid fees where required by applicable law (for example where
            you have a statutory right of withdrawal and cancel within the legal period).
          </li>
          <li>
            If you believe you were charged in error, were charged twice, or did not receive the
            plan you paid for, contact {contact} within 30 days of the charge with the invoice or
            payment reference. Verified billing errors are refunded in full to the original payment
            method.
          </li>
          <li>
            If we materially discontinue a feature you paid for or terminate your account without
            cause, we will refund the unused portion of any prepaid fees for the affected period.
          </li>
          <li>
            Approved refunds are issued through Stripe to the original payment method. Processing
            times depend on your bank or card issuer.
          </li>
        </LegalList>
      </LegalSection>

      <LegalSection title="5. Failed payments">
        <p>
          If a renewal payment fails, Stripe may retry it and we may keep your plan active during a
          short grace period. If payment still fails, paid features may be restricted until the
          balance is settled. Your data is never deleted solely because a payment failed, and you
          can export it at any time.
        </p>
      </LegalSection>

      <LegalSection title="6. Plan changes arranged with us">
        <p>
          Where a custom plan, trial extension or assisted plan change is agreed with you (for
          example an invoice or pilot arrangement), the terms confirmed with you at that time
          apply. Any change we make to your workspace is recorded in the audit log.
        </p>
      </LegalSection>

      <LegalSection title="7. How to request a refund">
        <p>
          Email {contact} with your account email, business name, invoice or payment reference and
          the reason for the request. We aim to respond within a few business days. This policy is
          governed by the laws applicable at the operator&apos;s place of business, without
          limiting mandatory consumer rights in your country of residence.
        </p>
      </LegalSection>

      <LegalSection title="8. Contact">
        <p>
          Billing or refund questions: {contact}
          {legal.address ? (
            <>
              {" "}
              · {legal.address}
            </>
          ) : null}
          .
        </p>
      </LegalSection>
    </LegalShell>
  );
}
