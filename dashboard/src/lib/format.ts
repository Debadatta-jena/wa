/** Date/time helpers. Every display helper accepts the business timezone. */

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function validTimeZone(timeZone?: string | null): string | undefined {
  if (!timeZone) return undefined;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone }).format(0);
    return timeZone;
  } catch {
    return undefined;
  }
}

function formatter(
  locale: string,
  options: Intl.DateTimeFormatOptions,
  timeZone?: string | null,
): Intl.DateTimeFormat {
  const tz = validTimeZone(timeZone);
  const key = `${locale}|${tz ?? "local"}|${JSON.stringify(options)}`;
  const existing = formatterCache.get(key);
  if (existing) return existing;
  const created = new Intl.DateTimeFormat(locale, { ...options, timeZone: tz });
  formatterCache.set(key, created);
  return created;
}

function safeDate(value?: number | null): Date | null {
  if (value === undefined || value === null || !Number.isFinite(value)) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function formatDateTime(
  value: number | null | undefined,
  timeZone?: string | null,
  locale = "en-US",
): string {
  const date = safeDate(value);
  if (!date) return "—";
  return formatter(locale, { dateStyle: "medium", timeStyle: "short" }, timeZone).format(date);
}

export function formatDate(
  value: number | null | undefined,
  timeZone?: string | null,
  locale = "en-US",
): string {
  const date = safeDate(value);
  if (!date) return "—";
  return formatter(locale, { dateStyle: "medium" }, timeZone).format(date);
}

export function formatTime(
  value: number | null | undefined,
  timeZone?: string | null,
  locale = "en-US",
): string {
  const date = safeDate(value);
  if (!date) return "—";
  return formatter(locale, { timeStyle: "short" }, timeZone).format(date);
}

export function formatWeekday(
  value: number | null | undefined,
  timeZone?: string | null,
  locale = "en-US",
): string {
  const date = safeDate(value);
  if (!date) return "—";
  return formatter(locale, { weekday: "short" }, timeZone).format(date);
}

/** Stable YYYY-MM-DD key in the given timezone. */
export function dayKey(value: number | null | undefined, timeZone?: string | null): string {
  const date = safeDate(value);
  if (!date) return "";
  const parts = formatter(
    "en-CA",
    { year: "numeric", month: "2-digit", day: "2-digit" },
    timeZone,
  ).formatToParts(date);
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

export interface DayBucket {
  key: string;
  label: string;
  dateLabel: string;
}

/** The last `count` calendar days (oldest first), ending today in `timeZone`. */
export function lastDays(count: number, timeZone?: string | null, now = Date.now()): DayBucket[] {
  const buckets: DayBucket[] = [];
  const dayMs = 24 * 60 * 60 * 1000;
  for (let i = count - 1; i >= 0; i -= 1) {
    const ts = now - i * dayMs;
    buckets.push({
      key: dayKey(ts, timeZone),
      label: formatWeekday(ts, timeZone),
      dateLabel: formatter("en-US", { month: "short", day: "numeric" }, timeZone).format(new Date(ts)),
    });
  }
  return buckets;
}

export function relativeTime(
  value: number | null | undefined,
  now = Date.now(),
  locale = "en-US",
): string {
  const date = safeDate(value);
  if (!date) return "—";
  const diffMs = value! - now;
  const abs = Math.abs(diffMs);
  const unit: Intl.RelativeTimeFormatUnit =
    abs < 60_000
      ? "second"
      : abs < 3_600_000
        ? "minute"
        : abs < 86_400_000
          ? "hour"
          : abs < 7 * 86_400_000
            ? "day"
            : abs < 30 * 86_400_000
              ? "week"
              : "month";
  const divisor =
    unit === "second"
      ? 1000
      : unit === "minute"
        ? 60_000
        : unit === "hour"
          ? 3_600_000
          : unit === "day"
            ? 86_400_000
            : unit === "week"
              ? 7 * 86_400_000
              : 30 * 86_400_000;
  return new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(
    Math.round(diffMs / divisor),
    unit,
  );
}

export const WEEKDAY_LABELS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;

export const WEEKDAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;/** Parse the API's comma-separated `days` column into weekday numbers. */
export function parseDays(days: string | null | undefined): number[] {
  if (!days) return [];
  return [
    ...new Set(
      days
        .split(",")
        .map((part) => Number(part.trim()))
        .filter((n) => Number.isInteger(n) && n >= 0 && n <= 6),
    ),
  ].sort((a, b) => a - b);
}

/**
 * Format integer cents as money in the business currency. Falls back to a
 * plain "CODE 12.34" string if the runtime rejects the currency code.
 */
export function formatMoney(
  cents: number | null | undefined,
  currency = "USD",
  locale = "en-US",
): string {
  const amount = Number.isFinite(cents) ? (cents as number) : 0;
  const code = (currency || "USD").toUpperCase();
  try {
    return new Intl.NumberFormat(locale, {
      style: "currency",
      currency: code,
      maximumFractionDigits: amount % 100 === 0 ? 0 : 2,
    }).format(amount / 100);
  } catch {
    return `${code} ${(amount / 100).toFixed(2)}`;
  }
}

/**
 * Format Meta cost micros (1 USD = 1,000,000 micros) as an estimated USD
 * amount. Sub-cent values keep four decimals so they are not hidden as $0.00.
 */
export function formatUsdMicros(micros: number | null | undefined): string {
  const value = (Number.isFinite(micros) ? (micros as number) : 0) / 1_000_000;
  if (value === 0) return "$0.00";
  return value < 0.01 ? `$${value.toFixed(4)}` : `$${value.toFixed(2)}`;
}

/** Compact money for chart axes/cards: `1.2k` style above 999. */
export function formatMoneyCompact(
  cents: number | null | undefined,
  currency = "USD",
  locale = "en-US",
): string {
  const amount = (Number.isFinite(cents) ? (cents as number) : 0) / 100;
  if (Math.abs(amount) < 1000) return formatMoney(cents, currency, locale);
  try {
    return new Intl.NumberFormat(locale, {
      style: "currency",
      currency: (currency || "USD").toUpperCase(),
      notation: "compact",
      maximumFractionDigits: 1,
    }).format(amount);
  } catch {
    return `${(currency || "USD").toUpperCase()} ${(amount / 1000).toFixed(1)}k`;
  }
}
