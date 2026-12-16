/** Shared pagination helpers for the list pages. */

export const PAGE_SIZE = 20;

/** Read a 1-based page number from a query param. */
export function pageFrom(value: string | string[] | undefined): number {
  const raw = Array.isArray(value) ? value[0] : value;
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed > 1 ? parsed : 1;
}

/** Offset for the API call backing a given page. */
export function pageOffset(page: number, size: number = PAGE_SIZE): number {
  return (Math.max(1, page) - 1) * size;
}

/**
 * Build a link that keeps every filter/customer param but moves to `page`.
 * Page 1 is represented by no `page` param, which keeps URLs clean.
 */
export function paginationHref(
  pathname: string,
  params: Record<string, string | string[] | undefined>,
  page: number,
): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (key === "page") continue;
    const first = Array.isArray(value) ? value[0] : value;
    if (first !== undefined && first !== "") search.set(key, first);
  }
  if (page > 1) search.set("page", String(page));
  const query = search.toString();
  return query ? `${pathname}?${query}` : pathname;
}
