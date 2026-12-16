import { cn } from "@/lib/cn";

export interface BarDatum {
  label: string;
  value: number;
  hint?: string;
}

export interface BarChartProps {
  data: BarDatum[];
  height?: number;
  className?: string;
  emptyLabel?: string;
}

/** Dependency-free vertical bar chart with accessible labels. */
export function BarChart({ data, height = 140, className, emptyLabel = "No data yet" }: BarChartProps) {
  const max = Math.max(1, ...data.map((d) => d.value));
  const total = data.reduce((sum, d) => sum + d.value, 0);

  if (!data.length) {
    return <p className="text-sm text-muted-foreground">{emptyLabel}</p>;
  }

  return (
    <div className={cn("space-y-2", className)}>
      <div
        className="flex items-end gap-1.5 sm:gap-3"
        style={{ height }}
        role="img"
        aria-label={`Bar chart, ${total} total. ${data
          .map((d) => `${d.label}: ${d.value}`)
          .join(", ")}`}
      >
        {data.map((datum) => {
          const percent = datum.value === 0 ? 0 : Math.max(6, Math.round((datum.value / max) * 100));
          return (
            <div key={datum.label} className="flex h-full min-w-0 flex-1 flex-col justify-end gap-1">
              <span className="text-center text-[11px] font-medium tabular-nums text-muted-foreground">
                {datum.value}
              </span>
              <div
                className={cn(
                  "w-full rounded-t transition-all",
                  datum.value > 0 ? "bg-emerald-500/80 dark:bg-emerald-500/70" : "bg-muted",
                )}
                style={{ height: `${datum.value > 0 ? percent : 4}%` }}
                title={datum.hint ? `${datum.hint}: ${datum.value}` : `${datum.label}: ${datum.value}`}
              />
            </div>
          );
        })}
      </div>
      <div className="flex gap-1.5 border-t pt-1.5 sm:gap-3">
        {data.map((datum) => (
          <div key={datum.label} className="min-w-0 flex-1 text-center">
            <p className="truncate text-[11px] font-medium text-muted-foreground">{datum.label}</p>
            {datum.hint ? (
              <p className="truncate text-[10px] text-muted-foreground/70">{datum.hint}</p>
            ) : null}
          </div>
        ))}
      </div>
    </div>
  );
}
