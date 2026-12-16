import { apiDownload } from "@/lib/api";
import { getSession } from "@/lib/auth";
import { getPrimaryBusiness } from "@/lib/data";

export const dynamic = "force-dynamic";

/** Owner-only JSON export passthrough (all data for the current business). */
export async function GET() {
  if (!(await getSession())) {
    return new Response("Unauthorized", { status: 401 });
  }
  const { business } = await getPrimaryBusiness();
  if (!business) {
    return new Response("No business configured", { status: 404 });
  }

  const result = await apiDownload(`/admin/businesses/${business.id}/export`);
  if (!result.ok) {
    return Response.json({ error: result.error }, { status: result.status });
  }

  const headers = new Headers();
  headers.set("content-type", result.response.headers.get("content-type") ?? "application/json; charset=utf-8");
  headers.set(
    "content-disposition",
    result.response.headers.get("content-disposition") ??
      `attachment; filename="business-${business.id}-export.json"`,
  );
  headers.set("cache-control", "no-store");
  return new Response(result.response.body, { status: 200, headers });
}
