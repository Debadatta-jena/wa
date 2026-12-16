"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";

import { requireSession } from "@/lib/auth";

/** Persist the business chosen in the switcher; only memberships are valid. */
export async function selectBusinessAction(formData: FormData): Promise<void> {
  const session = await requireSession();
  const id = Number(formData.get("businessId"));
  const match = session.businesses.find((business) => business.id === id);
  if (match) {
    const store = await cookies();
    store.set("bid", String(match.id), {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: 30 * 24 * 3600,
    });
  }
  redirect("/");
}
