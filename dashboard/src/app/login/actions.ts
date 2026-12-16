"use server";

import { redirect } from "next/navigation";

import { apiBase } from "@/lib/api";
import { createSessionCookie } from "@/lib/auth";
import { hasStrongSecret } from "@/lib/session";

export interface LoginState {
  error?: string;
}

export async function loginAction(_prev: LoginState, formData: FormData): Promise<LoginState> {
  if (process.env.NODE_ENV === "production" && !hasStrongSecret()) {
    return {
      error:
        "DASHBOARD_SECRET is not configured on the dashboard server. Set it to a random string of at least 16 characters before signing in.",
    };
  }

  const key = String(formData.get("key") ?? "").trim();
  if (!key) {
    return { error: "Enter your admin key to continue." };
  }

  try {
    const res = await fetch(`${apiBase()}/admin/businesses?limit=1`, {
      headers: { "x-api-key": key },
      cache: "no-store",
      signal: AbortSignal.timeout(8000),
    });

    if (res.status === 401 || res.status === 403) {
      return { error: "That admin key was rejected by the API." };
    }
    if (res.status === 503) {
      return { error: "The admin API is disabled on the server (ADMIN_KEY is not configured)." };
    }
    if (!res.ok) {
      return { error: `The API returned an unexpected status (${res.status}).` };
    }
  } catch {
    return {
      error: "Could not reach the API server. Make sure it is running and API_URL is correct.",
    };
  }

  await createSessionCookie();
  redirect("/");
}
