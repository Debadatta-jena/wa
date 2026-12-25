import type { Metadata } from "next";
import Link from "next/link";

import { LegalList, LegalSection, LegalShell } from "@/components/legal-shell";
import { legalIdentity } from "@/lib/legal";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Privacy Policy",
  description:
    "What personal data the WhatsApp booking platform processes, why, who it is shared with and how to exercise your rights.",
};

export default function PrivacyPage() {
  const legal = legalIdentity();
  const contact = legal.contactEmail ? (
    <a href={`mailto:${legal.contactEmail}`} className="underline underline-offset-2">
      {legal.contactEmail}
    </a>
  ) : (
    "the contact address published on this site"
  );

  return (
    <LegalShell title="Privacy Policy">
      <p>
        This Privacy Policy explains how {legal.entity} (&quot;we&quot;, &quot;us&quot; or
        &quot;our&quot;) handles personal data when you use the WhatsApp booking and messaging
        platform, including the staff dashboard, public chat pages and API (the &quot;Service&quot;).
        It should be read together with our{" "}
        <Link href="/terms" className="underline underline-offset-2">Terms of Service</Link>.
      </p>

      <LegalSection title="1. Who is responsible for your data">
        <p>
          Two kinds of data flow through the Service, and the responsibility is split accordingly:
        </p>
        <LegalList>
          <li>
            <strong>Business account data.</strong> When a business creates a workspace, we decide
            how that data (staff accounts, settings, usage and billing records) is processed, so we
            act as the controller for it.
          </li>
          <li>
            <strong>Customer Data.</strong> Contacts, messages, bookings and notes that a business
            uploads or receives from its own customers belong to that business. The business is the
            controller and decides the purposes of processing; we act as its processor and follow
            its instructions. If you are a customer of such a business and want to access, correct
            or delete your data, please contact that business first. We will assist the business
            where required.
          </li>
        </LegalList>
      </LegalSection>

      <LegalSection title="2. Data we process">
        <LegalList>
          <li>
            <strong>Account and security data:</strong> name, email address, hashed password
            (scrypt with a per-user salt), encrypted two-factor authentication secret, hashed
            recovery codes, account creation time and sign-in metadata (IP address and browser user
            agent stored with a session, session expiry, last activity).
          </li>
          <li>
            <strong>Business and configuration data:</strong> business name, public page slug,
            phone number ID, WhatsApp Business Account ID, services, prices, opening hours,
            holidays, time zone, currency, knowledge-base entries, bot flows, canned replies and
            message templates. WhatsApp access tokens, Meta app secrets and webhook verify tokens
            are stored encrypted at rest (AES-256-GCM).
          </li>
          <li>
            <strong>Customer Data:</strong> customer phone number, WhatsApp profile name, tags,
            imported CSV attributes, consent/opt-out status, bookings, conversation controls and
            internal notes, messages and their delivery status, campaigns and recipients, template
            details, and estimated per-message costs derived from configured Meta rates.
          </li>
          <li>
            <strong>Webhook and delivery records:</strong> Meta webhook payloads are partly stored
            (message or event identifiers and event metadata) to deduplicate deliveries and
            diagnose failures; status callbacks update message delivery state.
          </li>
          <li>
            <strong>Billing and plan data:</strong> plan, trial end date, subscription status,
            Stripe customer and subscription identifiers, and billing events received from Stripe
            (event id, type, timestamps). Card details are collected and stored by Stripe on its
            hosted checkout and customer portal pages; they never reach our servers.
          </li>
          <li>
            <strong>Audit and technical data:</strong> audit log entries for sensitive actions
            (for example signup, login events, staff changes, bookings, billing and data
            deletions), request logs (method, path, status, duration, request id), and aggregate
            metrics. Logs redact known secret fields and never include passwords or session tokens.
          </li>
        </LegalList>
      </LegalSection>

      <LegalSection title="3. Why we process data">
        <LegalList>
          <li>
            <strong>To provide the Service</strong> (contract): running the bot and inbox, sending
            replies and campaigns, managing bookings and schedules, providing the dashboard and
            account features.
          </li>
          <li>
            <strong>To secure the Service and prevent abuse</strong> (legitimate interests):
            authentication, two-factor challenges, rate limiting, audit logs, diagnostics and
            backup verification.
          </li>
          <li>
            <strong>To bill and manage subscriptions</strong> (contract and legal obligations):
            plan entitlements, trial reminders, invoices and records.
          </li>
          <li>
            <strong>To send service emails</strong> (contract/legitimate interests): invitations,
            password resets, trial reminders and security notices.
          </li>
          <li>
            <strong>To answer customer questions with AI</strong>, only when the workspace
            operator has configured an AI provider: the customer&apos;s question and relevant
            business context (services, hours, knowledge-base entries) are processed to draft a
            reply. A staff handoff is created instead when confidence is low or the provider is
            unavailable.
          </li>
          <li>
            <strong>To comply with law</strong> and to establish, exercise or defend legal claims.
          </li>
        </LegalList>
        <p>
          Where consent is required (for example for marketing messages sent through WhatsApp),
          the business sending those messages is responsible for obtaining and recording it and for
          honouring opt-out requests. The Service stores opt-out status and suppresses automated
          messages to opted-out contacts.
        </p>
      </LegalSection>

      <LegalSection title="4. Sharing and subprocessors">
        <p>We do not sell personal data. We share it only as needed to run the Service:</p>
        <LegalList>
          <li>
            <strong>Meta / WhatsApp Cloud API:</strong> message content, recipient phone numbers,
            templates and media links are sent to Meta to deliver WhatsApp messages and manage
            templates and subscriptions; inbound messages and delivery statuses come from Meta.
            Meta processes this data under its own terms.
          </li>
          <li>
            <strong>Stripe:</strong> handles payments, subscriptions, invoices and the customer
            billing portal. We receive customer identifiers, subscription status and billing event
            data from Stripe.
          </li>
          <li>
            <strong>Email provider:</strong> a configured transactional email provider (for
            example Resend) or the operator&apos;s configured mail command receives the recipient
            address and message text to deliver invitations, password resets and trial reminders.
          </li>
          <li>
            <strong>AI provider:</strong> the default local Ollama setup runs on the
            operator&apos;s own infrastructure. If the operator configures an OpenAI-compatible
            cloud provider, questions and relevant business context are sent to that provider.
          </li>
          <li>
            <strong>Hosting, database and backups:</strong> our hosting infrastructure and
            optional off-site backup target store the database and backups under the
            operator&apos;s control.
          </li>
          <li>
            <strong>Legal and safety disclosures:</strong> we may disclose data if required by law
            or to protect the rights, property or safety of users or the public.
          </li>
        </LegalList>
        <p>
          Some providers may process data outside your country. Where required, transfers rely on
          appropriate safeguards such as standard contractual clauses.
        </p>
      </LegalSection>

      <LegalSection title="5. Retention">
        <p>
          Contacts, bookings, campaigns, knowledge entries and settings are kept until the business
          owner deletes them or closes the business. Technical and historical records are pruned on
          a schedule by the service worker (configurable by the operator):
        </p>
        <LegalList>
          <li>expired sessions, refresh tokens, password resets, invitations and two-factor challenges: removed when they expire;</li>
          <li>webhook event records: 7 days by default;</li>
          <li>sent or permanently failed outbox jobs: 30 days by default;</li>
          <li>messages and per-message cost records: 365 days by default;</li>
          <li>audit log entries and internal conversation notes: 730 days by default.</li>
        </LegalList>
        <p>
          A setting of zero keeps that category indefinitely. When an owner deletes a business, its
          records are removed from the live database and user accounts that no longer belong to
          any business are closed, including their sessions and recovery data. Copies may remain
          in backups until the backup rotation replaces them, and we may retain records longer
          where the law requires it.
        </p>
      </LegalSection>

      <LegalSection title="6. How we protect data">
        <LegalList>
          <li>Passwords are stored as salted scrypt hashes; session, refresh, invitation, reset and recovery tokens are stored hashed.</li>
          <li>Tenant WhatsApp tokens, app secrets, verify tokens and two-factor secrets are encrypted at rest with AES-256-GCM.</li>
          <li>Dashboard and operator sessions use signed, httpOnly cookies and can be revoked per device; two-factor authentication with recovery codes is available.</li>
          <li>Tenant data is isolated per business by access checks on every request, and sensitive actions are written to the audit log.</li>
          <li>Backups are integrity-checked and restore-drilled, but as with any online service no method of transmission or storage is completely secure.</li>
        </LegalList>
      </LegalSection>

      <LegalSection title="7. Cookies and similar storage">
        <LegalList>
          <li>
            The dashboard sets signed, httpOnly cookies for the staff session and its refresh
            token, and the operator console sets separate cookies restricted to /ops. These are
            strictly necessary to keep you signed in.
          </li>
          <li>
            Your day/night preference is stored in your browser&apos;s local storage and is not
            sent to us.
          </li>
          <li>We do not use advertising or third-party analytics cookies.</li>
        </LegalList>
      </LegalSection>

      <LegalSection title="8. Your rights">
        <p>Depending on where you live (for example under the GDPR or India&apos;s DPDP Act), you may have the right to:</p>
        <LegalList>
          <li>access the personal data we hold about you and receive a copy;</li>
          <li>correct inaccurate data;</li>
          <li>delete your data or close your account;</li>
          <li>restrict or object to certain processing, or withdraw consent where processing is based on consent;</li>
          <li>receive data you provided in a portable format;</li>
          <li>complain to your local data protection authority.</li>
        </LegalList>
        <p>
          Business owners can exercise data access and deletion directly from Settings: download a
          JSON export of the business and delete the business (which closes orphaned user
          accounts). For any other request, contact {contact}. We may need to verify your identity
          before acting, and requests about Customer Data may be directed to the relevant business.
        </p>
      </LegalSection>

      <LegalSection title="9. Children">
        <p>
          The Service is intended for businesses and their staff, not for children. We do not
          knowingly collect personal data from children. Contact us if you believe a child has
          created an account or sent data through a business&apos;s chat page so we can remove it.
        </p>
      </LegalSection>

      <LegalSection title="10. Changes to this policy">
        <p>
          We may update this policy from time to time. The updated version will be posted here
          with a new &quot;Last updated&quot; date, and we will take reasonable steps to notify
          you of material changes (for example by email or in the dashboard).
        </p>
      </LegalSection>

      <LegalSection title="11. Contact">
        <p>
          Privacy questions or requests: {contact}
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
