import Link from "next/link";

import { buttonVariants } from "@/components/ui/button";
import { paginationHref } from "@/lib/pagination";

interface PaginationProps {
  page: number;
  hasMore: boolean;
  pathname: string;
  params: Record<string, string | string[] | undefined>;
  /** Optional known total, shown next to the page number. */
  total?: number;
}

/** Server-rendered Previous/Next controls that preserve the current filters. */
export function Pagination({ page, hasMore, pathname, params, total }: PaginationProps) {
  if (page <= 1 && !hasMore) return null;

  return (
    <nav
      aria-label="Pagination"
      className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t pt-4"
    >
      <p className="text-xs text-muted-foreground">
        Page {page}
        {typeof total === "number" ? ` · ${total} total` : ""}
      </p>
      <div className="flex items-center gap-2">
        {page > 1 ? (
          <Link
            href={paginationHref(pathname, params, page - 1)}
            className={buttonVariants({ variant: "outline", size: "sm" })}
            rel="prev"
          >
            Previous
          </Link>
        ) : null}
        {hasMore ? (
          <Link
            href={paginationHref(pathname, params, page + 1)}
            className={buttonVariants({ variant: "outline", size: "sm" })}
            rel="next"
          >
            Next
          </Link>
        ) : null}
      </div>
    </nav>
  );
}
