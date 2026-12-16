// Inbound webhook helpers, kept separate from the server so they are unit-testable.
import { wallClockString } from './time.js';
import { logger } from './logger.js';

/** "YYYY-MM-DD HH:mm" in the business timezone - chrono-node parses this back reliably. */
export function localStamp(ts, tz) {
  return wallClockString(tz, ts);
}

const SERVICE_ID = /^svc:/;
const TIME_ID = /^time:(\d{10,16})$/;

/**
 * Turn a WhatsApp message into text the bot understands.
 * Interactive replies carry an id we control ("svc:Haircut", "time:<epoch>"),
 * so tapping a button is equivalent to typing the service or the time.
 * @param {string|undefined} tz business IANA timezone (epoch -> wall clock)
 */
export function extractInboundText(message, tz) {
  if (!message) return null;

  if (message.type === 'text') return message.text?.body ?? null;
  if (message.type === 'button') return message.button?.text ?? null;
  if (message.type === 'interactive') {
    const reply = message.interactive?.button_reply || message.interactive?.list_reply;
    const id = String(reply?.id ?? '');
    if (!id) return reply?.title ?? null;
    if (SERVICE_ID.test(id)) return id.slice(4);
    const time = id.match(TIME_ID);
    if (time) return localStamp(Number(time[1]), tz);
    return reply?.title ?? null;
  }

  logger.debug('unsupported message type', { type: message.type });
  return null;
}

/** Human-readable placeholder for a message type the bot cannot read. */
const TYPE_LABELS = { audio: 'voice message', image: 'image', video: 'video', document: 'document', sticker: 'sticker', location: 'location', contacts: 'contact card' };

export function describeUnsupported(message) {
  const type = String(message?.type || 'message');
  const label = TYPE_LABELS[type] || type;
  const media = message?.[type] ?? {};
  const extra =
    (typeof media?.caption === 'string' && media.caption.trim()) ||
    (typeof media?.filename === 'string' && media.filename.trim()) ||
    '';
  return `[${label}]${extra ? ` ${extra.slice(0, 200)}` : ''}`;
}

/** Delivery receipts: sent -> delivered -> read, or failed with an error code. */
export function statusUpdate(status) {
  if (!status?.id) return null;
  const code = status.errors?.[0]?.code;
  return {
    wamid: String(status.id),
    status: String(status.status ?? 'unknown').slice(0, 32),
    errorCode: Number.isInteger(code) ? code : null,
  };
}
