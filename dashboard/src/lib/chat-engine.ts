// Customer-facing conversation engine for the web chat window.
//
// Deliberately dependency-free and deterministic: it runs in the browser (and in
// Node for tests), never calls an LLM and never writes to the database itself.
// Once the customer confirms, the chat window saves the booking through the
// dashboard's server route and only then shows the confirmation + reference.
//
// All wall-clock calculations use the business IANA timezone, so "tomorrow at 10"
// means 10:00 in the business's timezone regardless of the visitor's location.

export interface ChatService {
  name: string;
  minutes?: number;
  price_cents?: number;
  aliases?: string[];
}

export interface ChatProfile {
  name: string;
  currency: string;
  services: ChatService[];
  open_hour: number;
  close_hour: number;
  slot_minutes: number;
  /** 0 = Sunday .. 6 = Saturday */
  days: number[];
  timezone?: string | null;
  info?: string | null;
}

export type ChatStep = "idle" | "service" | "date" | "time" | "phone" | "name" | "confirm" | "change" | "booked";

export interface ChatState {
  step: ChatStep;
  service?: string;
  date?: string;
  time?: string;
  name?: string;
  phone?: string;
  suggested?: string;
}

export interface ChatReply {
  messages: string[];
  state: ChatState;
  /** The engine did not understand the message; the AI assistant can answer. */
  fallback?: boolean;
}

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const DAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const NUMBER_WORDS = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];

const RESET_RE = /\b(cancel|never ?mind|start over|restart|forget it|reset)\b/;
const HUMAN_RE = /\b(human|person|someone|staff|agent|representative|manager|team member)\b/;
const THANKS_RE = /\b(thanks|thank you|thx|cheers)\b/;
const HOURS_RE = /\b(hours?|open|opening|close|closing|timings?)\b/;
const LOCATION_RE =
  /\b(address|location|where|directions?|find you|parking|reach|contact|phone|call|email|visit)\b/;
const PRICE_RE = /\b(price|prices|pricing|cost|costs|how much|rate|rates|charge|charges|fee|fees)\b/;
const BOOK_RE = /\b(book|booking|appointment|reserve|reservation|schedule|slot|slots|available|availability)\b/;
// "what do you offer / products / services / menu" and "tell me about the shop".
const SERVICES_RE =
  /\b(services?|products?|offer|offering|menu|treatments?|what do you (do|have|sell)|what can you do)\b/;
const ABOUT_RE = /\b(about|details?|more info|information|who are you|what is this)\b/;
const YES_RE = /^(yes|yep|yeah|yup|sure|ok|okay|please|confirm|confirmed|do it|go ahead|that works|sounds good)[.!\s]*$/;
const NO_RE = /^(no|nope|nah|not really|don't|dont|change it)[.!\s]*$/;

/** Text that names a day, so a "time" reply can be recognised as a date change. */
const MENTIONS_DATE_RE =
  /\b(today|tomorrow|next|this|sunday|monday|tuesday|wednesday|thursday|friday|saturday|sun|mon|tue|wed|thu|fri|sat|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\b|\b\d{4}-\d{1,2}-\d{1,2}\b|\b\d{1,2}\/\d{1,2}\b/;

export function normalize(value: string): string {
  return String(value ?? "")
    .toLowerCase()
    .replace(/[’']/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

// ---------------------------------------------------------------------------
// Money, dates and times
// ---------------------------------------------------------------------------

export function formatMoney(cents: number | undefined, currency: string): string {
  if (cents === undefined || cents === null || !Number.isFinite(cents)) return "";
  const whole = Math.abs(cents) % 100 === 0;
  try {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: currency || "USD",
      minimumFractionDigits: whole ? 0 : 2,
      maximumFractionDigits: whole ? 0 : 2,
    }).format(cents / 100);
  } catch {
    return `${(cents / 100).toFixed(2)} ${currency || "USD"}`;
  }
}

/** 570 -> "9:30 AM"; 1440 -> "12:00 AM". */
export function clockLabel(minutes: number): string {
  const m = ((Math.round(minutes) % 1440) + 1440) % 1440;
  const h24 = Math.floor(m / 60);
  const mm = m % 60;
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}:${String(mm).padStart(2, "0")} ${h24 >= 12 ? "PM" : "AM"}`;
}

export interface WallClock {
  y: number;
  m: number;
  d: number;
  /** 0 = Sunday .. 6 = Saturday */
  weekday: number;
  /** minutes since midnight */
  minutes: number;
}

export function wallClock(now: number, timeZone?: string | null): WallClock {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timeZone || undefined,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(now));
  const read = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? 0);
  const y = read("year");
  const m = read("month");
  const d = read("day");
  return { y, m, d, weekday: weekdayOf(y, m, d), minutes: read("hour") * 60 + read("minute") };
}

function weekdayOf(y: number, m: number, d: number): number {
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

function isoOf(parts: { y: number; m: number; d: number }): string {
  return `${parts.y}-${String(parts.m).padStart(2, "0")}-${String(parts.d).padStart(2, "0")}`;
}

function partsOf(iso: string): { y: number; m: number; d: number } {
  const [y, m, d] = iso.split("-").map(Number);
  return { y, m, d };
}

function addDays(parts: { y: number; m: number; d: number }, days: number): { y: number; m: number; d: number } {
  const date = new Date(Date.UTC(parts.y, parts.m - 1, parts.d + days));
  return { y: date.getUTCFullYear(), m: date.getUTCMonth() + 1, d: date.getUTCDate() };
}

function daysInMonth(y: number, m: number): number {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** "Wed, 17 Dec" */
export function dateLabel(iso: string): string {
  const { y, m, d } = partsOf(iso);
  return `${DAY_SHORT[weekdayOf(y, m, d)]}, ${d} ${MONTH_SHORT[m - 1]}`;
}

export type DateResult = { date: string } | { error: "past" | "unknown" } | null;

/**
 * Read a date the way a customer would type it. Returns null when the text
 * contains no date at all, so callers can tell "not a date" from "bad date".
 */
export function parseDateInput(raw: string, today: WallClock): DateResult {
  const text = normalize(raw);
  if (!text) return null;
  const todayIso = isoOf(today);

  if (/\bday after tomorrow\b/.test(text)) {
    return { date: isoOf(addDays(today, 2)) };
  }
  if (/\btoday\b/.test(text)) return { date: todayIso };
  if (/\btomorrow\b/.test(text)) return { date: isoOf(addDays(today, 1)) };

  const iso = text.match(/\b(\d{4})-(\d{1,2})-(\d{1,2})\b/);
  if (iso) {
    const y = Number(iso[1]);
    const m = Number(iso[2]);
    const d = Number(iso[3]);
    if (m < 1 || m > 12 || d < 1 || d > daysInMonth(y, m)) return { error: "unknown" };
    const date = isoOf({ y, m, d });
    return date < todayIso ? { error: "past" } : { date };
  }

  const weekday = text.match(
    /\b(next\s+|this\s+)?(sunday|monday|tuesday|wednesday|thursday|friday|saturday|sun|mon|tue|wed|thu|fri|sat)\b/,
  );
  if (weekday) {
    const target = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"].indexOf(weekday[2].slice(0, 3));
    let delta = (target - today.weekday + 7) % 7;
    if (delta === 0 && weekday[1] === "next ") delta = 7;
    return { date: isoOf(addDays(today, delta)) };
  }

  const dayMonth = text.match(/\b(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{2,4}))?\b/);
  if (dayMonth) {
    let day = Number(dayMonth[1]);
    let month = Number(dayMonth[2]);
    if (month > 12 && day <= 12) {
      const swap = day;
      day = month;
      month = swap;
    }
    const rawYear = dayMonth[3] ? Number(dayMonth[3]) : null;
    const year = rawYear === null ? today.y : rawYear < 100 ? 2000 + rawYear : rawYear;
    if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return { error: "unknown" };
    let date = isoOf({ y: year, m: month, d: day });
    if (rawYear === null && date < todayIso) date = isoOf({ y: year + 1, m: month, d: day });
    return date < todayIso ? { error: "past" } : { date };
  }

  const monthNames = MONTHS.join("|");
  const dayFirst = text.match(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(${monthNames})[a-z]*\\b`));
  const monthFirst = text.match(new RegExp(`\\b(${monthNames})[a-z]*\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b`));
  if (dayFirst || monthFirst) {
    const day = Number(dayFirst ? dayFirst[1] : monthFirst?.[2]);
    const monthName = String(dayFirst ? dayFirst[2] : monthFirst?.[1]);
    const month = MONTHS.indexOf(monthName) + 1;
    const yearMatch = text.match(/\b(20\d{2})\b/);
    const year = yearMatch ? Number(yearMatch[1]) : today.y;
    if (day < 1 || day > daysInMonth(year, month)) return { error: "unknown" };
    let date = isoOf({ y: year, m: month, d: day });
    if (!yearMatch && date < todayIso) date = isoOf({ y: year + 1, m: month, d: day });
    return date < todayIso ? { error: "past" } : { date };
  }

  return null;
}

export function parseTimeInput(raw: string): { hour: number; minute: number; meridiem: "am" | "pm" | null } | null {
  // "10.30" is typed as a time in chat; keep the dot before stripping others.
  const text = normalize(raw)
    .replace(/\b(\d{1,2})\.(\d{2})\b/g, "$1:$2")
    .replace(/\./g, "");
  // A slash date such as "24/12" must not be read as a time.
  if (/\b\d{1,2}\/\d{1,2}\b/.test(text)) return null;

  const match = text.match(/\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = match[2] ? Number(match[2]) : 0;
  if (hour > 23 || minute > 59) return null;
  const meridiem = match[3] === "am" ? "am" : match[3] === "pm" ? "pm" : null;
  if (meridiem && hour > 12) return null;
  if (meridiem && hour === 0) return null;
  return { hour, minute, meridiem };
}

export function resolveMinutes(
  time: { hour: number; minute: number; meridiem: "am" | "pm" | null },
  profile: ChatProfile,
): number {
  let hour = time.hour;
  if (time.meridiem === "pm" && hour < 12) hour += 12;
  else if (time.meridiem === "am" && hour === 12) hour = 0;
  else if (!time.meridiem && hour >= 1 && hour < 12 && hour < profile.open_hour) hour += 12;
  return hour * 60 + time.minute;
}

export function serviceMinutes(profile: ChatProfile, serviceName?: string): number {
  const service = profile.services.find((item) => item.name === serviceName);
  const minutes = Number(service?.minutes);
  return Number.isFinite(minutes) && minutes > 0 ? minutes : profile.slot_minutes;
}

/** Start times still bookable on `date`, at least an hour from now for today. */
export function availableSlots(
  profile: ChatProfile,
  date: string,
  now: number,
  serviceName?: string,
  limit = 24,
): number[] {
  const wall = wallClock(now, profile.timezone);
  const todayIso = isoOf(wall);
  if (date < todayIso) return [];

  const duration = serviceMinutes(profile, serviceName);
  const start = Math.max(0, profile.open_hour * 60);
  const last = profile.close_hour * 60 - duration;
  const step = Math.max(5, profile.slot_minutes);
  const slots: number[] = [];
  for (let minutes = start; minutes <= last && slots.length < limit; minutes += step) {
    if (date === todayIso && minutes < wall.minutes + 60) continue;
    slots.push(minutes);
  }
  return slots;
}

export function nextOpenDay(profile: ChatProfile, from: string): string | null {
  const start = partsOf(from);
  for (let offset = 1; offset <= 14; offset += 1) {
    const candidate = addDays(start, offset);
    if (profile.days.includes(weekdayOf(candidate.y, candidate.m, candidate.d))) return isoOf(candidate);
  }
  return null;
}

export function daysLabel(days: number[]): string {
  const set = new Set(days);
  if (set.size === 0) return "by appointment";
  if (set.size === 7) return "every day";
  if ([1, 2, 3, 4, 5, 6].every((day) => set.has(day))) return "Mon–Sat";
  if ([1, 2, 3, 4, 5].every((day) => set.has(day))) return "Mon–Fri";

  const sorted = [...set].sort((a, b) => a - b);
  const parts: string[] = [];
  let runStart = sorted[0];
  let runEnd = sorted[0];
  for (let index = 1; index <= sorted.length; index += 1) {
    const day = sorted[index];
    if (day !== undefined && day === runEnd + 1) {
      runEnd = day;
      continue;
    }
    parts.push(runStart === runEnd ? DAY_SHORT[runStart] : `${DAY_SHORT[runStart]}–${DAY_SHORT[runEnd]}`);
    if (day === undefined) break;
    runStart = day;
    runEnd = day;
  }
  return parts.join(", ");
}

// ---------------------------------------------------------------------------
// Booking helpers
// ---------------------------------------------------------------------------

export function matchService(profile: ChatProfile, text: string): ChatService | null {
  const value = normalize(text);
  if (!value) return null;

  const asNumber = value.match(/^(?:option\s+|number\s+)?(\d{1,2})(?:st|nd|rd|th)?$/);
  if (asNumber) {
    const index = Number(asNumber[1]) - 1;
    return profile.services[index] ?? null;
  }

  if (value.split(" ").length <= 3) {
    const wordIndex = NUMBER_WORDS.findIndex(
      (word, index) => index < profile.services.length && new RegExp(`\\b${word}\\b`).test(value),
    );
    if (wordIndex >= 0) return profile.services[wordIndex] ?? null;
  }

  let best: ChatService | null = null;
  let bestLength = 0;
  for (const service of profile.services) {
    const keys = [service.name, ...(service.aliases ?? [])].map(normalize).filter(Boolean);
    for (const key of keys) {
      if (key.length > bestLength && value.includes(key)) {
        best = service;
        bestLength = key.length;
      }
    }
  }
  return best;
}

export function parseName(raw: string): string | null {
  let text = String(raw ?? "")
    .trim()
    .replace(/^(my name is|my name's|i am|i'm|this is|it's|its)\s+/i, "")
    .replace(/[.!]+$/, "")
    .trim();
  if (!text) return null;
  if (/\d/.test(text)) return null;
  if (!/^[\p{L}][\p{L}' .-]{0,39}$/u.test(text)) return null;
  if (text.split(/\s+/).length > 4) return null;
  return text.replace(/\s+/g, " ");
}

function priceLine(profile: ChatProfile, service: ChatService): string {
  const parts: string[] = [];
  if (service.minutes) parts.push(`${service.minutes} min`);
  const price = formatMoney(service.price_cents, profile.currency);
  if (price) parts.push(price);
  return parts.length ? ` (${parts.join(" · ")})` : "";
}

function serviceList(profile: ChatProfile): string {
  if (!profile.services.length) {
    return "This business hasn't listed its services in the chat yet. A team member can help you book one.";
  }
  const lines = profile.services.map(
    (service, index) => `${index + 1}. ${service.name}${priceLine(profile, service)}`,
  );
  return `Here's what we offer:\n${lines.join("\n")}\n\nWhich one would you like?`;
}

/** What the business can actually answer, used for greetings and fallbacks. */
function capabilities(profile: ChatProfile): string {
  const options = ["opening hours"];
  if (profile.services.length) options.unshift("bookings");
  if (profile.services.some((service) => Number.isFinite(service.price_cents))) options.push("prices");
  const info = String(profile.info ?? "").trim();
  if (info) options.push("shop details");
  if (options.length === 1) return options[0];
  return `${options.slice(0, -1).join(", ")} and ${options[options.length - 1]}`;
}

/** About the shop: what the owner wrote, the service menu and opening hours. */
function aboutAnswer(profile: ChatProfile): string {
  const lines: string[] = [];
  const info = String(profile.info ?? "").trim();
  if (info) lines.push(info);
  if (profile.services.length) {
    lines.push("Here's what we offer:");
    profile.services.forEach((service, index) => {
      lines.push(`${index + 1}. ${service.name}${priceLine(profile, service)}`);
    });
  } else {
    lines.push(`${profile.name} hasn't listed services in the chat yet.`);
  }
  lines.push(hoursLine(profile));
  return lines.join("\n");
}

function hoursLine(profile: ChatProfile): string {
  const open = clockLabel(profile.open_hour * 60);
  const close =
    profile.close_hour >= 24
      ? "midnight"
      : clockLabel(profile.close_hour * 60);
  return `We're open ${daysLabel(profile.days)}, ${open} – ${close}.`;
}

function priceAnswer(profile: ChatProfile, service: ChatService | null): string {
  if (service) {
    const price = formatMoney(service.price_cents, profile.currency);
    if (price) {
      return `A ${service.name}${service.minutes ? ` takes ${service.minutes} minutes and` : ""} costs ${price}.`;
    }
    return `A ${service.name}${service.minutes ? ` takes ${service.minutes} minutes` : ""}. A team member can confirm the price.`;
  }
  const lines = profile.services
    .filter((item) => Number.isFinite(item.price_cents))
    .map((item) => `• ${item.name} — ${formatMoney(item.price_cents, profile.currency)}`);
  if (!lines.length) return "A team member can share the exact prices for you.";
  return `Our prices:\n${lines.join("\n")}`;
}

function slotLine(profile: ChatProfile, date: string, now: number, serviceName?: string): string[] {
  const slots = availableSlots(profile, date, now, serviceName, 8);
  if (!slots.length) {
    const next = nextOpenDay(profile, date);
    return [
      next
        ? `I don't have any open times on ${dateLabel(date)}. The next open day is ${dateLabel(next)} — tell me which day works for you.`
        : `I don't have any open times on ${dateLabel(date)}. A team member can check the diary for you.`,
    ];
  }
  const label = dateLabel(date);
  const list = slots.map((minutes) => clockLabel(minutes)).join(", ");
  return [`Here are the open times on ${label}:\n${list}\n\nWhich time works for you?`];
}

/** Digits only, 8-15 of them (country code included). */
export function parsePhone(raw: string): string | null {
  const digits = String(raw ?? "").replace(/[^\d]/g, "");
  return digits.length >= 8 && digits.length <= 15 ? digits : null;
}

function summary(profile: ChatProfile, state: ChatState): string {
  const service = profile.services.find((item) => item.name === state.service);
  const price = service ? formatMoney(service.price_cents, profile.currency) : "";
  const lines = [
    "Just to confirm:",
    `• ${state.service}${price ? ` — ${price}` : ""}`,
    `• ${dateLabel(state.date ?? "")} at ${clockLabel(Number(state.time))}`,
    `• Name: ${state.name}`,
  ];
  if (state.phone) lines.push(`• Phone: ${state.phone}`);
  lines.push("");
  lines.push('Reply "yes" to confirm, or "no" to change something.');
  return lines.join("\n");
}

/** Final message, shown only after the booking has been saved. */
export function confirmationMessages(
  profile: ChatProfile,
  state: ChatState,
  reference: string,
): string[] {
  const service = profile.services.find((item) => item.name === state.service);
  const price = service ? formatMoney(service.price_cents, profile.currency) : "";
  const firstName = state.name ? state.name.split(" ")[0] : "";
  return [
    "Confirmed! ✅",
    `${state.service} on ${dateLabel(state.date ?? "")} at ${clockLabel(Number(state.time))}${
      price ? ` (${price})` : ""
    }.`,
    `Your reference is ${reference}.`,
    `We'll send you a reminder 24 hours before. See you then${firstName ? `, ${firstName}` : ""}!`,
  ];
}

function askDate(profile: ChatProfile, serviceName: string): string[] {
  const service = profile.services.find((item) => item.name === serviceName);
  const detail = service ? priceLine(profile, service) : "";
  return [
    `Great choice${detail ? ` — a ${service?.name}${detail}` : ""}.`,
    'What day works best? You can say "tomorrow", "Friday" or "24 Dec".',
  ];
}

function askTime(profile: ChatProfile, state: ChatState, now: number): string[] {
  if (!state.date) {
    return ['What day would you like? You can say "tomorrow" or "24 Dec".'];
  }
  const slots = slotLine(profile, state.date, now, state.service);
  return slots;
}

function askName(state: ChatState): string[] {
  const when = `${dateLabel(state.date ?? "")} at ${clockLabel(Number(state.time))}`;
  return [`Perfect — ${when}. What name should I put on the booking?`];
}

function askPhone(state: ChatState): string[] {
  const firstName = state.name ? state.name.split(" ")[0] : "";
  return [
    `Thanks${firstName ? `, ${firstName}` : ""}. What's the best mobile number for your reminder? Include the country code.`,
  ];
}

function beginBooking(profile: ChatProfile, date?: string): ChatReply {
  if (!profile.services.length) {
    return {
      messages: [
        `I can't take appointments for ${profile.name} in this chat yet - a team member can help you book.`,
        hoursLine(profile),
      ],
      state: { step: "idle" },
    };
  }
  const state: ChatState = { step: "service", ...(date ? { date } : {}) };
  const intro = date ? `Noted — ${dateLabel(date)}.\n\n` : "";
  return { messages: [`${intro}${serviceList(profile)}`], state };
}

function answerHours(profile: ChatProfile, state: ChatState, now: number): ChatReply {
  const messages = [hoursLine(profile)];
  if (state.step === "service") messages.push(serviceList(profile));
  else if (state.step === "date") messages.push("What day would you like for your appointment?");
  else if (state.step === "time") messages.push(...askTime(profile, state, now));
  else messages.push("Would you like to book an appointment?");
  return { messages, state };
}

// ---------------------------------------------------------------------------
// Main responder
// ---------------------------------------------------------------------------

export function greeting(profile: ChatProfile): string[] {
  return [
    `Hi! 👋 Welcome to ${profile.name}.\nI can help with ${capabilities(profile)}. What can I help you with?`,
  ];
}

export function respond(
  profile: ChatProfile,
  state: ChatState,
  raw: string,
  now: number = Date.now(),
): ChatReply {
  const text = String(raw ?? "").trim();
  if (!text) return { messages: ["Sorry, I didn't catch that."], state };

  const value = normalize(text);
  const wall = wallClock(now, profile.timezone);

  if (RESET_RE.test(value)) {
    return {
      messages: ["No problem — I've cleared that. What would you like to do next?"],
      state: { step: "idle" },
    };
  }

  if (HUMAN_RE.test(value)) {
    // No staff member can join the web chat, so never promise one will.
    const info = String(profile.info ?? "").trim();
    return {
      messages: [
        "I can't transfer this chat to a person, but I can take a booking or share our opening hours.",
        ...(info ? [info] : ["For anything else, please contact the business directly."]),
      ],
      state: { ...state, step: "idle" },
    };
  }

  if (THANKS_RE.test(value) && state.step === "idle") {
    return { messages: ["You're welcome! Anything else I can help with?"], state };
  }

  // Mid-booking change requests ("can we change the time?").
  if (
    state.service &&
    /\b(change|different|another|instead|actually|move)\b/.test(value)
  ) {
    if (/\b(service|treatment)\b/.test(value)) {
      return { messages: [serviceList(profile)], state: { ...state, step: "service", time: undefined } };
    }
    if (/\b(day|date)\b/.test(value)) {
      return {
        messages: ['Sure — what day would you like? You can say "tomorrow" or "24 Dec".'],
        state: { ...state, step: "date", time: undefined },
      };
    }
    if (/\btime\b/.test(value)) {
      return { messages: askTime(profile, state, now), state: { ...state, step: "time" } };
    }
  }

  if (HOURS_RE.test(value) && state.step !== "name" && state.step !== "phone" && state.step !== "time") {
    return answerHours(profile, state, now);
  }

  if (LOCATION_RE.test(value) && state.step !== "name" && state.step !== "phone") {
    const info = String(profile.info ?? "").trim();
    return {
      messages: [
        info
          ? info
          : `You'll find us at ${profile.name}. The full address is included with your booking confirmation.`,
      ],
      state,
    };
  }

  const priceIntent = PRICE_RE.test(value);
  if (priceIntent && state.step !== "name" && state.step !== "phone") {
    const service = matchService(profile, value) ?? (state.service
      ? profile.services.find((item) => item.name === state.service) ?? null
      : null);
    return { messages: [priceAnswer(profile, service)], state };
  }

  // "What do you offer / sell?", "tell me about the shop", "what is your product".
  const servicesIntent = SERVICES_RE.test(value);
  const aboutIntent = ABOUT_RE.test(value);
  if ((servicesIntent || aboutIntent) && state.step !== "name" && state.step !== "phone") {
    // A named service gets its own details, not the whole shop blurb.
    const named = matchService(profile, value);
    if (named) {
      const price = formatMoney(named.price_cents, profile.currency);
      const detail = `${named.name}${named.minutes ? ` takes ${named.minutes} minutes` : ""}${price ? ` and costs ${price}` : ""}.`;
      return {
        messages: [
          state.step === "idle"
            ? `${detail} Would you like to book it? Just say "book".`
            : `${detail} Would you like to book a different service, day or time?`,
        ],
        state,
      };
    }
    if (servicesIntent && profile.services.length) {
      const next: ChatState = state.step === "idle" ? { ...state, step: "service" } : state;
      return { messages: [serviceList(profile)], state: next };
    }
    const lines = aboutAnswer(profile);
    // Mid-booking the prompt must not invite a "yes" the flow cannot use.
    const prompt =
      state.step === "idle"
        ? profile.services.length
          ? "Would you like to book an appointment?"
          : "What else can I help with?"
        : "";
    return { messages: [prompt ? `${lines}\n\n${prompt}` : lines], state };
  }

  switch (state.step) {
    case "service": {
      const service = matchService(profile, value);
      if (service) {
        const next: ChatState = { ...state, step: "date", service: service.name };
        return { messages: askDate(profile, service.name), state: next };
      }
      if (BOOK_RE.test(value)) {
        return { messages: [serviceList(profile)], state };
      }
      return { messages: [`Sorry, I didn't catch that.\n${serviceList(profile)}`], state };
    }

    case "date": {
      // "yes" here means "yes, I still want to book" - ask for the day instead
      // of pretending it was an unreadable date.
      if (!state.suggested && YES_RE.test(value)) {
        return {
          messages: ['Great - what day works best? You can say "tomorrow", "Friday" or "24 Dec".'],
          state,
        };
      }
      if (state.suggested && YES_RE.test(value)) {
        const next: ChatState = { ...state, step: "time", date: state.suggested, suggested: undefined };
        return { messages: askTime(profile, next, now), state: next };
      }
      const parsed = parseDateInput(value, wall);
      if (parsed && "date" in parsed) {
        const dateParts = partsOf(parsed.date);
        const weekday = weekdayOf(dateParts.y, dateParts.m, dateParts.d);
        if (!profile.days.includes(weekday)) {
          const next = nextOpenDay(profile, parsed.date);
          const label = dateLabel(parsed.date);
          if (!next) {
            return {
              messages: [`We're closed on ${label}. A team member can help you find a time.`],
              state,
            };
          }
          return {
            messages: [
              `We're closed on ${DAY_NAMES[weekday]}. The next available day is ${dateLabel(next)}.`,
              "Would that work?",
            ],
            state: { ...state, suggested: next },
          };
        }
        const next: ChatState = { ...state, step: "time", date: parsed.date, suggested: undefined };
        return { messages: askTime(profile, next, now), state: next };
      }
      if (parsed && "error" in parsed && parsed.error === "past") {
        return { messages: ["That date has already passed. What day would you like?"], state };
      }
      if (BOOK_RE.test(value)) {
        return {
          messages: ['What day works best? You can say "tomorrow", "Friday" or "24 Dec".'],
          state,
        };
      }
      return {
        messages: [
          'I couldn\'t read that date. Try "tomorrow", "Friday" or "24 Dec".',
        ],
        state,
      };
    }

    case "time": {
      // A day can arrive instead of a time ("tomorrow"): move the date.
      if (MENTIONS_DATE_RE.test(value)) {
        const parsedDate = parseDateInput(value, wall);
        if (parsedDate && "date" in parsedDate) {
          const next: ChatState = { ...state, date: parsedDate.date, time: undefined };
          return { messages: askTime(profile, next, now), state: next };
        }
      }

      const time = parseTimeInput(value);
      if (!time || !state.date) {
        return {
          messages: [
            "I didn't catch a time. You can say 10:00 AM, 3 PM or 15:30.",
            ...(state.date ? slotLine(profile, state.date, now, state.service) : []),
          ],
          state,
        };
      }

      const minutes = resolveMinutes(time, profile);
      const open = profile.open_hour * 60;
      const latest = profile.close_hour * 60 - serviceMinutes(profile, state.service);
      if (minutes < open || minutes > latest) {
        return {
          messages: [`We're open ${clockLabel(open)} – ${clockLabel(profile.close_hour * 60)}.`, ...slotLine(profile, state.date, now, state.service)],
          state,
        };
      }

      const step = Math.max(5, profile.slot_minutes);
      if ((minutes - open) % step !== 0) {
        return {
          messages: [
            `We book in ${step}-minute slots.`,
            ...slotLine(profile, state.date, now, state.service),
          ],
          state,
        };
      }

      const isToday = state.date === isoOf(wall);
      if (isToday && minutes < wall.minutes + 60) {
        return {
          messages: ["That time has already passed today.", ...slotLine(profile, state.date, now, state.service)],
          state,
        };
      }
      const slots = availableSlots(profile, state.date, now, state.service);
      if (!slots.includes(minutes)) {
        return { messages: slotLine(profile, state.date, now, state.service), state };
      }

      // When the server says the slot was taken, the customer picks a new time
      // with their name and number already known: go straight to the summary.
      const at = String(minutes);
      if (state.name && state.phone) {
        const next: ChatState = { ...state, step: "confirm", time: at };
        return { messages: [summary(profile, next)], state: next };
      }
      if (state.name) {
        const next: ChatState = { ...state, step: "phone", time: at };
        return { messages: askPhone(next), state: next };
      }
      const next: ChatState = { ...state, step: "name", time: at };
      return { messages: askName(next), state: next };
    }

    case "name": {
      const name = parseName(text);
      if (!name) {
        return {
          messages: [
            "Sorry, I didn't catch the name. It's just so the team knows who to expect.",
          ],
          state,
        };
      }
      const next: ChatState = { ...state, step: "phone", name };
      return { messages: askPhone(next), state: next };
    }

    case "phone": {
      const phone = parsePhone(text);
      if (!phone) {
        return {
          messages: [
            "That doesn't look like a mobile number. Please include the country code, for example +44 7700 900123.",
          ],
          state,
        };
      }
      const next: ChatState = { ...state, step: "confirm", phone };
      return { messages: [summary(profile, next)], state: next };
    }

    case "confirm": {
      if (YES_RE.test(value)) {
        // The UI saves the booking first and only then shows confirmationMessages().
        return { messages: [], state: { ...state, step: "booked" } };
      }
      if (NO_RE.test(value)) {
        return {
          messages: ["No problem. Would you like to change the service, the date or the time?"],
          state: { ...state, step: "change" },
        };
      }
      return {
        messages: ['Reply "yes" to confirm, or "no" to change something.'],
        state,
      };
    }

    case "change": {
      if (/\b(service|treatment)\b/.test(value)) {
        return { messages: [serviceList(profile)], state: { ...state, step: "service", time: undefined } };
      }
      if (/\b(day|date)\b/.test(value)) {
        return {
          messages: ['Sure — what day would you like? You can say "tomorrow" or "24 Dec".'],
          state: { ...state, step: "date", time: undefined },
        };
      }
      if (/\btime\b/.test(value)) {
        return { messages: askTime(profile, state, now), state: { ...state, step: "time" } };
      }
      return {
        messages: ["Would you like to change the service, the date or the time?"],
        state,
      };
    }

    default:
      break;
  }

  // ---- idle -------------------------------------------------------------

  if (YES_RE.test(value)) {
    return beginBooking(profile);
  }
  if (NO_RE.test(value)) {
    return { messages: ["No problem. I'm here if you need anything."], state: { step: "idle" } };
  }

  const service = matchService(profile, value);

  if (BOOK_RE.test(value)) {
    if (service) {
      const next: ChatState = { step: "date", service: service.name };
      return { messages: askDate(profile, service.name), state: next };
    }
    if (state.date) {
      return { messages: [serviceList(profile)], state: { step: "service", date: state.date } };
    }
    return beginBooking(profile);
  }

  const date = parseDateInput(value, wall);
  if (date && "date" in date) {
    const next: ChatState = { step: "service", date: date.date };
    return {
      messages: [`Noted — ${dateLabel(date.date)}.\n\n${serviceList(profile)}`],
      state: next,
    };
  }

  if (service && value.split(" ").length <= 4) {
    const next: ChatState = { step: "date", service: service.name };
    return { messages: askDate(profile, service.name), state: next };
  }

  if (/^(hi|hello|hey|good (morning|afternoon|evening)|namaste|hola|yo)\b/.test(value)) {
    return { messages: greeting(profile), state: { step: "idle" } };
  }

  return {
    messages: [
      `I can help with ${capabilities(profile)}. ${
        profile.services.length ? "Would you like to book an appointment?" : "What would you like to know?"
      }`,
    ],
    state: { step: "idle" },
    fallback: true,
  };
}
