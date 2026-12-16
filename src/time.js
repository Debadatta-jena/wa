// Timezone helpers built on Intl (no dependencies).
// All persisted timestamps stay epoch-ms; only wall-clock interpretation is zoned.

const FORMATTERS = new Map();
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function formatter(tz) {
  const key = tz || 'system';
  if (!FORMATTERS.has(key)) {
    FORMATTERS.set(
      key,
      new Intl.DateTimeFormat('en-US', {
        timeZone: tz || undefined,
        hourCycle: 'h23',
        weekday: 'short',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      }),
    );
  }
  return FORMATTERS.get(key);
}

/**
 * Wall-clock parts of an instant in a timezone.
 * @param {string|undefined} tz IANA zone; undefined = server local time
 * @returns {{year:number, month:number, day:number, hour:number, minute:number, second:number, weekday:number}}
 */
export function zonedParts(tz, epoch = Date.now()) {
  const parts = formatter(tz).formatToParts(new Date(epoch));
  const get = (type) => parts.find((p) => p.type === type)?.value;
  return {
    year: Number(get('year')),
    month: Number(get('month')),
    day: Number(get('day')),
    hour: Number(get('hour')),
    minute: Number(get('minute')),
    second: Number(get('second')),
    weekday: WEEKDAYS.indexOf(String(get('weekday'))),
  };
}

const pad = (n, width = 2) => String(n).padStart(width, '0');

/** YYYY-MM-DD in the given timezone. */
export function dateKey(tz, epoch = Date.now()) {
  const p = zonedParts(tz, epoch);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}

/** Minutes since midnight in the given timezone. */
export function minutesOfDay(tz, epoch) {
  const p = zonedParts(tz, epoch);
  return p.hour * 60 + p.minute;
}

/**
 * The reverse of zonedParts: interpret wall-clock components as a timezone-local
 * instant and return epoch ms. Iterates to converge across DST offsets.
 */
export function zonedToEpoch(tz, { year, month, day, hour = 0, minute = 0, second = 0 }) {
  const desired = Date.UTC(year, month - 1, day, hour, minute, second);
  let guess = desired;

  for (let i = 0; i < 4; i++) {
    const p = zonedParts(tz, guess);
    const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
    const diff = desired - asUtc;
    if (diff === 0) break;
    guess += diff;
  }
  return guess;
}

export function sameZonedDay(tz, a, b) {
  return dateKey(tz, a) === dateKey(tz, b);
}

/** "YYYY-MM-DD HH:mm" in a timezone - chrono-node parses this back reliably. */
export function wallClockString(tz, epoch) {
  const p = zonedParts(tz, epoch);
  return `${p.year}-${pad(p.month)}-${pad(p.day)} ${pad(p.hour)}:${pad(p.minute)}`;
}

export function formatInZone(tz, epoch, options) {
  return new Intl.DateTimeFormat('en-GB', { timeZone: tz || undefined, ...options }).format(new Date(epoch));
}

/** Build a Date whose local components equal the business-local wall clock. */
export function zonedReferenceDate(tz, epoch = Date.now()) {
  const p = zonedParts(tz, epoch);
  return new Date(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
}

export function isValidTimeZone(tz) {
  if (!tz) return true;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}
