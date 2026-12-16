import "server-only";

import { cache } from "react";

import { apiGet } from "@/lib/api";
import type {
  Analytics,
  BookingCounts,
  Business,
  Contact,
  ConversationPage,
  Holiday,
  HourWindow,
  Resource,
  Service,
  TagSummary,
  WaitlistEntry,
} from "@/lib/types";

export interface BusinessLoad {
  business: Business | null;
  reachable: boolean;
  error: string | null;
  status: number;
}

/**
 * The product is a single-business dashboard: pick the first business returned
 * by the admin API. Cached per request so the layout and pages share one call.
 */
export const getPrimaryBusiness = cache(async (): Promise<BusinessLoad> => {
  const result = await apiGet<Business[]>("/admin/businesses?limit=1");
  if (!result.ok) {
    return { business: null, reachable: false, error: result.error, status: result.status };
  }
  return {
    business: Array.isArray(result.data) ? (result.data[0] ?? null) : null,
    reachable: true,
    error: null,
    status: 200,
  };
});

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
  { limit = 21, offset = 0 }: { limit?: number; offset?: number } = {},
): Promise<ConversationLoad> {
  const result = await apiGet<ConversationPage>(
    `/admin/businesses/${businessId}/conversations?limit=${limit}&offset=${offset}`,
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
