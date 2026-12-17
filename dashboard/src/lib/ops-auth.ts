import "server-only";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";

import { apiGetWithToken } from "@/lib/api";
import { secureCookies } from "@/lib/auth";
import {
  OPS_COOKIE,
  OPS_REFRESH_COOKIE,
  SESSION_TTL_SECONDS,
  signSession,
  verifySession,
} from "@/lib/session";

export const OPS_HOME = "/ops";
export const OPS_LOGIN_PATH = "/ops/login";

export interface OpsSessionUser {
  id: number;
  email: string;
  name?: string | null;
}

export interface OpsSession {
  token: string;
  expiresAt: number;
  user: OpsSessionUser;
}

interface MeResponse {
  user: OpsSessionUser;
}

/**
 * SaaS operator accounts. Deliberately separate from tenant roles: being an
 * owner of one business grants nothing across tenants. The allow-list lives on
 * the dashboard server (PLATFORM_ADMIN_EMAILS), never in tenant data.
 */
export function platformAdminEmails(): string[] {
  return String(process.env.PLATFORM_ADMIN_EMAILS ?? "")
    .split(",")
    .map((email) => email.trim().toLowerCase())
    .filter(Boolean);
}

export function isPlatformOperator(email: string | null | undefined): boolean {
  return Boolean(email) && platformAdminEmails().includes(String(email).toLowerCase());
}

/**
 * The verified operator session for this request, or null. The underlying
 * token is a normal API user session; operator access additionally requires
 * the email to be on the allow-list, checked on every request.
 */
export const getOpsSession = cache(async (): Promise<OpsSession | null> => {
  const store = await cookies();
  const payload = await verifySession(store.get(OPS_COOKIE)?.value);
  if (!payload) return null;

  const result = await apiGetWithToken<MeResponse>("/auth/me", payload.token);
  if (!result.ok || !result.data?.user) return null;
  if (!isPlatformOperator(result.data.user.email)) return null;

  return { token: payload.token, expiresAt: payload.expiresAt, user: result.data.user };
});

export async function requireOpsSession(): Promise<OpsSession> {
  const session = await getOpsSession();
  if (!session) redirect(OPS_LOGIN_PATH);
  return session;
}

export async function createOpsSessionCookie(
  token: string,
  expiresAt?: number,
  refreshToken?: string,
  refreshExpiresAt?: number,
): Promise<void> {
  const store = await cookies();
  const secure = await secureCookies();
  const expiry = expiresAt && expiresAt > Date.now() ? expiresAt : Date.now() + SESSION_TTL_SECONDS * 1000;
  store.set(OPS_COOKIE, await signSession(token, expiry), {
    httpOnly: true,
    sameSite: "lax",
    secure,
    // Scoped to the operator console: the tenant dashboard never receives it.
    path: "/ops",
    maxAge: Math.max(1, Math.floor((expiry - Date.now()) / 1000)),
  });
  if (refreshToken && refreshExpiresAt && refreshExpiresAt > Date.now()) {
    store.set(OPS_REFRESH_COOKIE, await signSession(refreshToken, refreshExpiresAt), {
      httpOnly: true,
      sameSite: "lax",
      secure,
      path: "/ops",
      maxAge: Math.max(1, Math.floor((refreshExpiresAt - Date.now()) / 1000)),
    });
  }
}

export async function destroyOpsSessionCookie(): Promise<void> {
  const store = await cookies();
  const secure = await secureCookies();
  store.set(OPS_COOKIE, "", { httpOnly: true, sameSite: "lax", secure, path: "/ops", maxAge: 0 });
  store.set(OPS_REFRESH_COOKIE, "", { httpOnly: true, sameSite: "lax", secure, path: "/ops", maxAge: 0 });
}
