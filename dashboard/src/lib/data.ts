import "server-only";

import { cache } from "react";

import { apiGet, apiGetCached, apiRequest } from "@/lib/api";
import { getSession, readBusinessCookie, selectedBusiness } from "@/lib/auth";
import type { PublicBusiness } from "@/lib/chat-profile";
import type {
  Analytics,
  BookingCounts,
  Business,
  CannedResponse,
  Contact,
  ConversationDetail,
  ConversationPage,
  Holiday,
  HourWindow,
  Resource,
  Service,
  TagSummary,
  TeamMember,
  WaitlistEntry,
} from "@/lib/types";

export interface BusinessLoad {
  business: Business | null;
  reachable: boolean;
  error: string | null;
  status: number;
}

/**
 * The business the signed-in user is currently working on: the one selected in
 * the switcher (cookie `bid`) or their first membership. The API enforces
 * membership, so a tampered cookie can only ever select a business the user
 * already belongs to. Cached per request so layout and pages share one call.
 */
export const getPrimaryBusiness = cache(async (): Promise<BusinessLoad> => {
  const session = await getSession();
  if (!session) {
    return { business: null, reachable: false, error: "Sign in to continue.", status: 401 };
  }
  const selected = selectedBusiness(session, await readBusinessCookie());
  if (!selected) return { business: null, reachable: true, error: null, status: 200 };

  const result = await apiGet<Business>(`/admin/businesses/${selected.id}`);
  if (!result.ok) {
    return {
      business: null,
      reachable: result.status !== 0,
      error: result.error,
      status: result.status,
    };
  }
  return {
    business: { ...result.data, role: selected.role ?? null },
    reachable: true,
    error: null,
    status: 200,
  };
});

/** Role of the signed-in user in the current business ("owner" | "staff" | ...). */
export async function currentRole(): Promise<string | null> {
  const { business } = await getPrimaryBusiness();
  const role = business?.role;
  return typeof role === "string" ? role : null;
}

export async function isOwner(): Promise<boolean> {
  return (await currentRole()) === "owner";
}

// ---------------------------------------------------------------------------
// Public chat data (no session): the customer-facing page is cached and can be
// served from a CDN, so these calls never touch cookies.
// ---------------------------------------------------------------------------

export interface PublicBusinessLoad {
  profile: PublicBusiness | null;
  status: number;
  error: string | null;
}

export async function getPublicBusiness(slug: string): Promise<PublicBusinessLoad> {
  const result = await apiGetCached<PublicBusiness>(
    `/public/businesses/${encodeURIComponent(slug)}`,
    60,
  );
  if (!result.ok) return { profile: null, status: result.status, error: result.error };
  return { profile: result.data, status: 200, error: null };
}

/** First business slug for the legacy /chat URL (shared admin key). */
export async function getFirstBusinessSlug(): Promise<string | null> {
  const result = await apiRequest<Business[]>("/admin/businesses?limit=1", {
    auth: "key",
    revalidateSeconds: 60,
  });
  if (!result.ok || !Array.isArray(result.data)) return null;
  const slug = result.data[0]?.slug;
  return typeof slug === "string" && slug ? slug : null;
}

export interface InvitationInfo {
  email: string;
  role: string;
  business_name: string;
  expires_at: number;
}

/** Invitation details for the signup page; invalid or expired tokens are null. */
export async function getInvitation(token: string): Promise<InvitationInfo | null> {
  const result = await apiRequest<InvitationInfo>(
    `/auth/invitations?token=${encodeURIComponent(token)}`,
    { auth: "none" },
  );
  return result.ok ? result.data : null;
}

export function parseServices(business: Business | null | undefined): Service[] {
  if (!business?.services) return [];
  try {
    const parsed: unknown = JSON.parse(business.services);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object")
      .map((item) => ({
        name: typeof item.name === "string" ? item.name : "",
        minutes: typeof item.minutes === "number" ? item.minutes : Number(item.minutes) || 0,
        ...(Number.isFinite(Number(item.price_cents))
          ? { price_cents: Number(item.price_cents) }
          : {}),
        aliases: Array.isArray(item.aliases)
          ? item.aliases.filter((a): a is string => typeof a === "string")
          : undefined,
      }))
      .filter((service) => service.name.length > 0);
  } catch {
    return [];
  }
}

export function businessTimezone(business: Business | null | undefined): string | undefined {
  const tz = business?.timezone;
  return typeof tz === "string" && tz.trim() ? tz.trim() : undefined;
}

export function isOptedOut(contact: Contact): boolean {
  return contact.opted_out === true || contact.opted_out === 1;
}

/** Best-effort contacts lookup; the endpoint may not exist yet. */
export async function getContacts(
  businessId: number,
  {
    limit = 500,
    offset = 0,
    tag,
  }: { limit?: number; offset?: number; tag?: string | null } = {},
): Promise<{ ok: true; contacts: Contact[] } | { ok: false; notFound: boolean; error: string }> {
  const query = new URLSearchParams({ limit: String(limit), offset: String(offset) });
  if (tag) query.set("tag", tag);
  const result = await apiGet<Contact[]>(
    `/admin/businesses/${businessId}/contacts?${query.toString()}`,
  );
  if (!result.ok) {
    return { ok: false, notFound: result.notFound, error: result.error };
  }
  return { ok: true, contacts: Array.isArray(result.data) ? result.data : [] };
}

/** Tag usage counts; missing endpoint (older API) is an empty list. */
export function getTags(businessId: number): Promise<ListLoad<TagSummary>> {
  return listLoad<TagSummary>(`/admin/businesses/${businessId}/tags`);
}

/** One contact; a missing row is a normal state, not an error. */
export async function getContact(
  businessId: number,
  phone: string,
): Promise<{ ok: true; contact: Contact | null } | { ok: false; error: string }> {
  const result = await apiGet<Contact>(
    `/admin/businesses/${businessId}/contacts/${encodeURIComponent(phone)}`,
  );
  if (!result.ok) {
    if (result.notFound) return { ok: true, contact: null };
    return { ok: false, error: result.error };
  }
  return { ok: true, contact: result.data };
}

export interface ConversationLoad {
  ok: boolean;
  items: ConversationPage["items"];
  total: number;
  error: string | null;
  notFound: boolean;
}

/** Paginated inbox: the API groups by customer so pages are always correct. */
export async function getConversations(
  businessId: number,
  {
    limit = 21,
    offset = 0,
    status,
    assigned,
  }: {
    limit?: number;
    offset?: number;
    status?: string | null;
    assigned?: string | null;
  } = {},
): Promise<ConversationLoad> {
  const query = new URLSearchParams({ limit: String(limit), offset: String(offset) });
  if (status) query.set("status", status);
  if (assigned) query.set("assigned", assigned);
  const result = await apiGet<ConversationPage>(
    `/admin/businesses/${businessId}/conversations?${query.toString()}`,
  );
  if (!result.ok) {
    return { ok: false, items: [], total: 0, error: result.error, notFound: result.notFound };
  }
  const page = result.data && typeof result.data === "object" ? result.data : null;
  return {
    ok: true,
    items: Array.isArray(page?.items) ? page.items : [],
    total: Number(page?.total) || 0,
    error: null,
    notFound: false,
  };
}

export interface ConversationDetailLoad {
  ok: boolean;
  detail: ConversationDetail | null;
  error: string | null;
  notFound: boolean;
}

/** Assignment, status, CSW expiry and internal notes for one conversation. */
export async function getConversationDetail(
  businessId: number,
  customer: string,
): Promise<ConversationDetailLoad> {
  const result = await apiGet<ConversationDetail>(
    `/admin/businesses/${businessId}/conversations/${encodeURIComponent(customer)}`,
  );
  if (!result.ok) {
    return { ok: false, detail: null, error: result.error, notFound: result.notFound };
  }
  const data = result.data;
  return {
    ok: true,
    detail: {
      customer: data.customer ?? customer,
      name: data.name ?? null,
      state: data.state ?? {},
      assignee: data.assignee ?? null,
      notes: Array.isArray(data.notes) ? data.notes : [],
      message_count: Number(data.message_count) || 0,
      csw_expires_at: data.csw_expires_at ?? null,
    },
    error: null,
    notFound: false,
  };
}

/** Team members for the assignment picker. */
export async function getTeam(businessId: number): Promise<TeamMember[]> {
  const result = await apiGet<TeamMember[]>(`/admin/businesses/${businessId}/team`);
  return result.ok && Array.isArray(result.data) ? result.data : [];
}

/** Reusable replies inserted into the composer. */
export async function getCannedResponses(
  businessId: number,
): Promise<{ ok: boolean; items: CannedResponse[]; error: string | null }> {
  const result = await apiGet<CannedResponse[]>(
    `/admin/businesses/${businessId}/canned-responses`,
  );
  if (!result.ok) return { ok: false, items: [], error: result.error };
  return { ok: true, items: Array.isArray(result.data) ? result.data : [], error: null };
}

/** Tab counts so pagination never hides how many bookings exist. */
export async function getBookingCounts(
  businessId: number,
): Promise<{ ok: true; counts: BookingCounts } | { ok: false; error: string }> {
  const result = await apiGet<BookingCounts>(`/admin/businesses/${businessId}/bookings/counts`);
  if (!result.ok) return { ok: false, error: result.error };
  const data = result.data ?? { all: 0, confirmed: 0, cancelled: 0, upcoming: 0 };
  return {
    ok: true,
    counts: {
      all: Number(data.all) || 0,
      confirmed: Number(data.confirmed) || 0,
      cancelled: Number(data.cancelled) || 0,
      upcoming: Number(data.upcoming) || 0,
    },
  };
}

export interface ListLoad<T> {
  ok: boolean;
  items: T[];
  error: string | null;
  notFound: boolean;
}

/** Fetch a list endpoint defensively: bad/older API shapes become an empty list. */
async function listLoad<T>(path: string): Promise<ListLoad<T>> {
  const result = await apiGet<T[]>(path);
  if (!result.ok) {
    return { ok: false, items: [], error: result.error, notFound: result.notFound };
  }
  return {
    ok: true,
    items: Array.isArray(result.data) ? result.data : [],
    error: null,
    notFound: false,
  };
}

export function getResources(businessId: number): Promise<ListLoad<Resource>> {
  return listLoad<Resource>(`/admin/businesses/${businessId}/resources`);
}

export function getHours(businessId: number): Promise<ListLoad<HourWindow>> {
  return listLoad<HourWindow>(`/admin/businesses/${businessId}/hours`);
}

export function getHolidays(businessId: number): Promise<ListLoad<Holiday>> {
  return listLoad<Holiday>(`/admin/businesses/${businessId}/holidays`);
}

export function getWaitlist(businessId: number): Promise<ListLoad<WaitlistEntry>> {
  return listLoad<WaitlistEntry>(`/admin/businesses/${businessId}/waitlist`);
}

/** Signed read-only calendar feed path for staff calendar apps. */
export async function getCalendarLink(
  businessId: number,
): Promise<{ ok: true; path: string } | { ok: false; error: string }> {
  const result = await apiGet<{ path?: unknown }>(`/admin/businesses/${businessId}/calendar`);
  if (!result.ok) return { ok: false, error: result.error };
  const path = typeof result.data?.path === "string" ? result.data.path : "";
  if (!path) return { ok: false, error: "The API did not return a calendar path." };
  return { ok: true, path };
}

export interface AnalyticsLoad {
  analytics: Analytics | null;
  error: string | null;
  notFound: boolean;
}
/** Owner-facing KPIs. The API aggregates server-side so totals are exact. */
export async function getAnalytics(businessId: number, days = 30): Promise<AnalyticsLoad> {
  const result = await apiGet<Analytics>(
    `/admin/businesses/${businessId}/analytics?days=${days}`,
  );
  if (!result.ok) {
    return { analytics: null, error: result.error, notFound: result.notFound };
  }
  const data = result.data;
  if (!data || typeof data !== "object") {
    return { analytics: null, error: "Unexpected analytics response.", notFound: false };
  }
  return {
    analytics: {
      ...data,
      series: Array.isArray(data.series) ? data.series : [],
      services: Array.isArray(data.services) ? data.services : [],
      campaigns: Array.isArray(data.campaigns) ? data.campaigns : [],
      outbox: data.outbox && typeof data.outbox === "object" ? data.outbox : {},
    },
    error: null,
    notFound: false,
  };
}
