import type { Metadata } from "next";
import Link from "next/link";

import { LegalList, LegalSection, LegalShell } from "@/components/legal-shell";
import { legalIdentity } from "@/lib/legal";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Terms of Service",
  description: "Terms that govern use of the WhatsApp booking and messaging platform.",
};

export default function TermsPage() {
  const legal = legalIdentity();
  const contact = legal.contactEmail ? (
    <a href={`mailto:${legal.contactEmail}`} className="underline underline-offset-2">
      {legal.contactEmail}
    </a>
  ) : (
    "the contact address published on this site"
  );

  return (
    <LegalShell title="Terms of Service">
      <p>
        These Terms of Service (&quot;Terms&quot;) are an agreement between you and {legal.entity}{" "}
        (&quot;we&quot;, &quot;us&quot; or &quot;our&quot;) governing your access to and use of the
        WhatsApp booking and messaging platform, including the staff dashboard, public web chat
        pages, API endpoints and related services (together, the &quot;Service&quot;). By creating
        an account or using the Service you agree to these Terms on behalf of yourself and the
        business you represent. If you do not agree, do not use the Service.
      </p>

      <LegalSection title="1. The Service">
        <p>
          The Service helps appointment-based businesses answer customer messages, manage bookings
          and schedules, run opt-in campaigns and give staff a shared inbox, primarily over the
          WhatsApp Business Platform and through a public web chat page. Features may depend on
          third-party services (for example Meta&apos;s WhatsApp Cloud API, Stripe and email
          delivery) and on the plan you choose. We may add, change or retire features, and we do
          not guarantee that the Service will be uninterrupted, error-free or available in every
          country.
        </p>
      </LegalSection>

      <LegalSection title="2. Accounts and security">
        <LegalList>
          <li>You must give accurate account information and keep it current.</li>
          <li>
            Keep your password, authenticator and recovery codes confidential. You are responsible
            for activity under your account, and we recommend enabling two-factor authentication.
          </li>
          <li>
            A business owner controls which staff can join that business and with which role
            (owner or staff). Staff can access the business&apos;s conversations, bookings, contacts
            and settings according to their permissions.
          </li>
          <li>
            Tell us promptly at {contact} if you believe your account or a connected WhatsApp
            channel has been compromised.
          </li>
        </LegalList>
      </LegalSection>

      <LegalSection title="3. Acceptable use">
        <p>You agree to use the Service only in compliance with applicable law. In particular you must:</p>
        <LegalList>
          <li>
            comply with Meta&apos;s WhatsApp Business terms, policies and messaging rules, including
            template approval and the customer service window;
          </li>
          <li>
            send messages and campaigns only to customers who have given you the required consent
            or opted in, and honour opt-outs promptly (the Service records and enforces opt-outs
            for automated messages);
          </li>
          <li>
            not send spam, unlawful, deceptive, harassing or infringing content, or use the
            Service to impersonate another person or business;
          </li>
          <li>
            not probe, disrupt or overload the Service, attempt to access another tenant&apos;s
            data, reverse engineer protected parts of the Service, or resell it without our
            written permission;
          </li>
          <li>not use another person&apos;s phone number or WhatsApp account without authority.</li>
        </LegalList>
        <p>
          We may suspend or limit access to prevent harm, comply with law or enforce these Terms.
        </p>
      </LegalSection>

      <LegalSection title="4. Customer data and privacy">
        <p>
          You (or your business) own the data you and your staff enter into the Service and the data
          your customers send through it, such as contacts, messages, bookings, notes, templates and
          knowledge entries (&quot;Customer Data&quot;). You grant us the limited right to host,
          process and transmit Customer Data as needed to provide and secure the Service, as
          described in our <Link href="/privacy" className="underline underline-offset-2">Privacy Policy</Link>.
        </p>
        <p>
          For personal data of your customers, your business is the controller and we act as a
          processor on your instructions. You are responsible for providing any required notices,
          obtaining a lawful basis for messaging and handling data-subject requests. Owners can
          export the business&apos;s data and delete the business from Settings at any time.
        </p>
      </LegalSection>

      <LegalSection title="5. Plans, trials and billing">
        <LegalList>
          <li>
            New accounts start on a free trial (the duration is shown on the{" "}
            <Link href="/pricing" className="underline underline-offset-2">pricing page</Link>); a
            free plan may also be available. Plan limits (staff, contacts and campaigns per month)
            are described on the pricing page and enforced by the Service.
          </li>
          <li>
            Paid plans are billed in advance through our payment processor, Stripe, at the interval
            configured for the selected price (for example monthly) and renew automatically until
            cancelled. Prices, taxes and any applicable discounts are shown at checkout.
          </li>
          <li>
            You can cancel or change your plan from the Billing page (which opens Stripe&apos;s
            customer portal when a Stripe customer exists) or by contacting {contact}. Cancellation
            stops future renewals; unless stated otherwise, access continues until the end of the
            period you have already paid for. Refunds are governed by our{" "}
            <Link href="/refund" className="underline underline-offset-2">Refund Policy</Link>.
          </li>
          <li>
            If a subscription payment fails, we may retry it and may keep the plan active during a
            short grace period before restricting paid features. Your data stays readable and
            exportable even when paid features are restricted.
          </li>
          <li>
            We may change plan prices or limits for future billing periods by giving notice before
            your next renewal; changes do not affect the period you have already paid for. We may
            also set up a custom plan or trial extension with a business; any such change is
            recorded in the Service.
          </li>
        </LegalList>
      </LegalSection>

      <LegalSection title="6. Third-party services">
        <p>
          The Service relies on third parties such as Meta (WhatsApp), Stripe (payments), our email
          provider and our hosting infrastructure. Their services are governed by their own terms,
          and we are not responsible for outages, policy decisions or actions of those providers
          (for example a template rejected by Meta or a payment declined by a bank). If the
          operator of your workspace configures a cloud AI provider, questions asked through the
          bot may be sent to that provider to generate an answer; with the default local AI
          configuration, questions are processed on the operator&apos;s own server.
        </p>
      </LegalSection>

      <LegalSection title="7. Data export and closure">
        <p>
          An owner can download a JSON export of the business from Settings and, after typing the
          business name to confirm, delete the business. Deletion removes the business&apos;s
          bookings, contacts, messages, campaigns, knowledge and settings from the live database,
          removes staff memberships, and closes the user account of anyone who no longer belongs
          to another business. Backups are retained on a rotation and age out as described in the
          Privacy Policy. Legal hold or statutory retention obligations may require us to keep
          certain records longer.
        </p>
      </LegalSection>

      <LegalSection title="8. Disclaimers">
        <p>
          The Service is provided &quot;as is&quot; and &quot;as available&quot; to the extent
          permitted by law. We do not warrant that messages will be delivered or read by
          customers, that a template will be approved by Meta, or that the Service will meet
          requirements not expressly agreed in writing. Nothing in these Terms excludes a warranty
          or right that cannot lawfully be excluded.
        </p>
      </LegalSection>

      <LegalSection title="9. Limitation of liability">
        <p>
          To the extent permitted by law, neither party is liable for indirect or consequential
          loss, loss of profit, revenue, goodwill or anticipated savings, or loss of data that a
          reasonable backup practice would have prevented. Our total liability arising out of or
          relating to the Service is limited to the fees you paid for the Service in the twelve
          months before the event giving rise to the claim. These limits do not apply to your
          payment obligations, either party&apos;s fraud or wilful misconduct, or liability that
          cannot be limited by law.
        </p>
      </LegalSection>

      <LegalSection title="10. Indemnity">
        <p>
          You will defend and indemnify us against third-party claims arising from Customer Data
          or from your use of the Service in breach of these Terms or applicable law, including
          claims by customers about messages you sent or did not have consent to send, provided
          we promptly notify you and cooperate in the defence.
        </p>
      </LegalSection>

      <LegalSection title="11. Termination">
        <p>
          You may stop using the Service and delete your business at any time. We may terminate
          these Terms or suspend access for material breach, unlawful use, non-payment or risk to
          the Service or other users. Where reasonable, we will give notice so you can export
          Customer Data. Sections 4, 8, 9, 10, 12 and 13 survive termination.
        </p>
      </LegalSection>

      <LegalSection title="12. Changes to these Terms">
        <p>
          We may update these Terms to reflect changes to the Service or the law. The updated
          version will be posted on this page with a new &quot;Last updated&quot; date, and we will
          give reasonable notice of material changes (for example by email where the workspace
          has an email provider configured, or in the dashboard). Continued use after the
          effective date means you accept the updated Terms.
        </p>
      </LegalSection>

      <LegalSection title="13. Governing law and disputes">
        <p>
          These Terms are governed by the laws that apply at the operator&apos;s place of business,
          without regard to conflict-of-law rules, unless the law of your country requires
          otherwise. The courts of {legal.jurisdiction} have jurisdiction over disputes, subject
          to any mandatory consumer protections. Before filing a claim, please contact us so we
          can try to resolve the issue informally.
        </p>
      </LegalSection>

      <LegalSection title="14. Contact">
        <p>
          Questions about these Terms: {contact}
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
