import { apiDownload } from "@/lib/api";
import { isAuthenticated } from "@/lib/auth";
import { getPrimaryBusiness } from "@/lib/data";

export const dynamic = "force-dynamic";

/** Authenticated contacts CSV passthrough. */
export async function GET(request: Request) {
  if (!(await isAuthenticated())) {
    return new Response("Unauthorized", { status: 401 });
  }
  const { business } = await getPrimaryBusiness();
  if (!business) {
    return new Response("No business configured", { status: 404 });
  }

  const tag = new URL(request.url).searchParams.get("tag");
  const suffix = tag ? `?tag=${encodeURIComponent(tag)}` : "";

  const result = await apiDownload(`/admin/businesses/${business.id}/contacts.csv${suffix}`);
  if (!result.ok) {
    return Response.json({ error: result.error }, { status: result.status });
  }

  const headers = new Headers();
  headers.set("content-type", result.response.headers.get("content-type") ?? "text/csv; charset=utf-8");
  headers.set(
    "content-disposition",
    result.response.headers.get("content-disposition") ??
      `attachment; filename="contacts-${new Date().toISOString().slice(0, 10)}.csv"`,
  );
  headers.set("cache-control", "no-store");
  return new Response(result.response.body, { status: 200, headers });
}
