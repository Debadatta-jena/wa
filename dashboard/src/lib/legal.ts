// Operator identity shown on the public legal pages (/terms, /privacy, /refund).
//
// Configured through runtime env (see .env.example) so one dashboard image can
// be deployed for a specific business. The pages are server-rendered on demand
// so these values can be changed without rebuilding the image.
export interface LegalIdentity {
  /** Registered business / operator name shown as "we" / "us". */
  entity: string;
  /** Contact address for legal, privacy and billing requests. */
  contactEmail: string;
  /** Postal address shown on the legal pages (optional). */
  address: string;
  /** Governing law / courts line shown in the Terms and Refund Policy. */
  jurisdiction: string;
}

export function legalIdentity(): LegalIdentity {
  return {
    entity: process.env.LEGAL_ENTITY_NAME?.trim() || "the operator of this service",
    contactEmail:
      process.env.LEGAL_CONTACT_EMAIL?.trim() || process.env.SALES_EMAIL?.trim() || "",
    address: process.env.LEGAL_ADDRESS?.trim() || "",
    jurisdiction: process.env.LEGAL_JURISDICTION?.trim() || "the courts applicable to the operator's place of business",
  };
}

/** Shown on every legal page; bump when the text changes materially. */
export const LEGAL_LAST_UPDATED = "25 December 2026";
