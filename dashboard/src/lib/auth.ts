import "server-only";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";

import { apiGetWithToken } from "@/lib/api";
import {
  REFRESH_COOKIE,
  SESSION_COOKIE,
  SESSION_TTL_SECONDS,
  signSession,
  verifySession,
} from "@/lib/session";

export interface SessionUser {
  id: number;
  email: string;
  name?: string | null;
}

export interface SessionBusiness {
  id: number;
  name: string;
  slug?: string | null;
  currency?: string | null;
  role?: string | null;
  plan?: string | null;
  subscription_status?: string | null;
  trial_ends_at?: number | null;
}

export interface DashboardSession {
  token: string;
  expiresAt: number;
  user: SessionUser;
  businesses: SessionBusiness[];
}

interface MeResponse {
  user: SessionUser;
  businesses: SessionBusiness[];
}

/** Business selected in the switcher (cookie `bid`), else the first one. */
export function selectedBusiness(session: DashboardSession, requested?: string | null): SessionBusiness | null {
  const wanted = Number(requested);
  if (Number.isInteger(wanted) && wanted > 0) {
    const match = session.businesses.find((business) => business.id === wanted);
    if (match) return match;
  }
  return session.businesses[0] ?? null;
}

export async function readBusinessCookie(): Promise<string | undefined> {
  const store = await cookies();
  return store.get("bid")?.value;
}

/**
 * The verified session for this request, or null. Validated against the API so
 * a revoked session stops working immediately; cached per request so layout,
 * pages and actions share one roundtrip.
 */
export const getSession = cache(async (): Promise<DashboardSession | null> => {
  const store = await cookies();
  const payload = await verifySession(store.get(SESSION_COOKIE)?.value);
  if (!payload) return null;

  const result = await apiGetWithToken<MeResponse>("/auth/me", payload.token);
  if (!result.ok || !result.data?.user) return null;

  return {
    token: payload.token,
    expiresAt: payload.expiresAt,
    user: result.data.user,
    businesses: Array.isArray(result.data.businesses) ? result.data.businesses : [],
  };
});

export async function requireSession(): Promise<DashboardSession> {
  const session = await getSession();
  if (!session) redirect("/login");
  return session;
}

export async function requireBusiness() {
  const session = await requireSession();
  const business = selectedBusiness(session, await readBusinessCookie());
  if (!business) redirect("/signup");
  return { session, business };
}

/**
 * Whether auth cookies must be marked Secure. Only when the request really is
 * HTTPS: a Secure cookie sent over plain HTTP is silently dropped by the
 * browser, which turns every navigation into a login redirect on self-hosted
 * HTTP deployments (the proxy sets x-forwarded-proto when TLS terminates there).
 */
export async function secureCookies(): Promise<boolean> {
  if (process.env.NODE_ENV !== "production") return false;
  const store = await headers();
  const proto = (store.get("x-forwarded-proto") ?? "").split(",")[0].trim().toLowerCase();
  return proto === "https";
}

export async function createSessionCookie(
  token: string,
  expiresAt?: number,
  refreshToken?: string,
  refreshExpiresAt?: number,
): Promise<void> {
  const store = await cookies();
  const secure = await secureCookies();
  const expiry = expiresAt && expiresAt > Date.now() ? expiresAt : Date.now() + SESSION_TTL_SECONDS * 1000;
  store.set(SESSION_COOKIE, await signSession(token, expiry), {
    httpOnly: true,
    sameSite: "lax",
    secure,
    path: "/",
    maxAge: Math.max(1, Math.floor((expiry - Date.now()) / 1000)),
  });
  // Kept in its own cookie: the middleware can silently rotate it when the
  // bearer token expires, without ever exposing it to page JavaScript.
  if (refreshToken && refreshExpiresAt && refreshExpiresAt > Date.now()) {
    store.set(REFRESH_COOKIE, await signSession(refreshToken, refreshExpiresAt), {
      httpOnly: true,
      sameSite: "lax",
      secure,
      path: "/",
      maxAge: Math.max(1, Math.floor((refreshExpiresAt - Date.now()) / 1000)),
    });
  }
  // The business selection belongs to the previous session; drop it.
  store.delete("bid");
}

export async function destroySessionCookie(): Promise<void> {
  const store = await cookies();
  const secure = await secureCookies();
  store.set(SESSION_COOKIE, "", { httpOnly: true, sameSite: "lax", secure, path: "/", maxAge: 0 });
  store.set(REFRESH_COOKIE, "", { httpOnly: true, sameSite: "lax", secure, path: "/", maxAge: 0 });
  store.delete("bid");
}

/** Only allow same-origin paths as a post-login destination. */
export function safeNext(value: unknown, fallback = "/"): string {
  const next = typeof value === "string" ? value : "";
  if (!next.startsWith("/") || next.startsWith("//") || next.startsWith("/\\")) return fallback;
  return next;
}
