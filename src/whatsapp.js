import { config } from './config.js';
import { logger } from './logger.js';

const MAX_TEXT = 4096; // Cloud API limit per text message
const SEND_TIMEOUT_MS = 15_000;
const MAX_BODY = 1024; // interactive body limit
const MAX_BUTTONS = 3;
const MAX_ROWS = 10;

const cut = (value, max) => [...String(value ?? '')].slice(0, max).join('');

/** E.164-ish normalisation: digits only, no "+", no spaces/dashes. */
export function normalizePhone(to) {
  return String(to ?? '').replace(/[^\d]/g, '');
}

/** Split long replies on line boundaries, then on whitespace, then hard-cut. */
export function chunkText(text, limit = MAX_TEXT) {
  const src = String(text ?? '');
  if (src.length <= limit) return [src];

  const parts = [];
  let rest = src;
  while (rest.length > limit) {
    const window = rest.slice(0, limit);
    let cutAt = window.lastIndexOf('\n');
    if (cutAt < limit * 0.5) cutAt = window.lastIndexOf(' ');
    if (cutAt < limit * 0.5) cutAt = limit;
    parts.push(rest.slice(0, cutAt).trim());
    rest = rest.slice(cutAt).trim();
  }
  if (rest) parts.push(rest);
  return parts.filter(Boolean);
}

// ---------------------------------------------------------------------------
// Payload builders (pure - unit tested without the network)
// ---------------------------------------------------------------------------
export function textPayload(to, body) {
  return {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to: normalizePhone(to),
    type: 'text',
    text: { body: String(body ?? ''), preview_url: false },
  };
}

/**
 * Business-initiated message (outside the 24h window).
 * Positional params map to {{1}}, {{2}}, {{3}} in the approved template body.
 * Meta allows body parameters up to 1024 characters.
 */
export function templatePayload(to, name, language = 'en_US', params = []) {
  return {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to: normalizePhone(to),
    type: 'template',
    template: {
      name,
      language: { code: language || 'en_US' },
      ...(params.length
        ? {
            components: [
              { type: 'body', parameters: params.map((p) => ({ type: 'text', text: cut(p, 1024) })) },
            ],
          }
        : {}),
    },
  };
}

export const MEDIA_TYPES = ['image', 'video', 'document', 'audio'];

/**
 * Media message (image/video/document/audio) from a public link or a media id
 * previously uploaded to Meta. Audio has no caption and documents may set a
 * filename; the Graph API rejects unknown keys, so build the object carefully.
 */
export function mediaPayload(to, { type, link, id, caption, filename } = {}) {
  const mediaType = String(type ?? '').toLowerCase();
  if (!MEDIA_TYPES.includes(mediaType)) throw new Error(`unsupported media type: ${mediaType}`);

  const media = {};
  if (link) media.link = String(link);
  else media.id = String(id ?? '');

  if (caption && mediaType !== 'audio') media.caption = cut(caption, 1024);
  if (filename && mediaType === 'document') media.filename = cut(filename, 240);

  return {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to: normalizePhone(to),
    type: mediaType,
    [mediaType]: media,
  };
}

/**
 * A reply with tappable options. WhatsApp allows 3 reply buttons or 10 list rows,
 * so the shape is chosen automatically. Falls back to plain text when it does not fit.
 * @param {{ body: string, quickReplies?: Array<{id?: string, title: string, description?: string}> }} options
 */
export function interactivePayload(to, { body, quickReplies = [] } = {}) {
  const text = String(body ?? '');
  const options = Array.isArray(quickReplies) ? quickReplies.filter((r) => r && r.title) : [];

  if (!options.length || text.length > MAX_BODY) return textPayload(to, text);

  if (options.length <= MAX_BUTTONS) {
    return {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: normalizePhone(to),
      type: 'interactive',
      interactive: {
        type: 'button',
        body: { text },
        action: {
          buttons: options.map((option, i) => ({
            type: 'reply',
            reply: { id: cut(option.id ?? String(i), 256), title: cut(option.title, 20) },
          })),
        },
      },
    };
  }

  return {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to: normalizePhone(to),
    type: 'interactive',
    interactive: {
      type: 'list',
      body: { text },
      action: {
        button: 'Choose',
        sections: [
          {
            title: 'Options',
            rows: options.slice(0, MAX_ROWS).map((option, i) => ({
              id: cut(option.id ?? String(i), 200),
              title: cut(option.title, 24),
              ...(option.description ? { description: cut(option.description, 72) } : {}),
            })),
          },
        ],
      },
    },
  };
}

// ---------------------------------------------------------------------------
// Transport
// ---------------------------------------------------------------------------
/**
 * POST a payload to the Graph API.
 * Never throws: the outbox worker needs a result, not an exception.
 * @returns {Promise<{ok: boolean, wamid?: string|null, demo?: boolean, error?: string, retryable?: boolean}>}
 */
export async function deliver({ phoneNumberId, token, payload }) {
  const auth = token || config.waToken;
  const to = payload?.to ?? 'unknown';

  if (phoneNumberId === 'demo') {
    if (config.isProd) {
      return { ok: false, retryable: false, error: 'demo phone_number_id is disabled in production' };
    }
    logger.info('demo send (not delivered)', { to, type: payload?.type });
    return { ok: true, demo: true };
  }

  // In production a missing token is a configuration error: never pretend the
  // message was delivered, or the outbox would drop it silently.
  if (!auth) {
    if (config.isProd) {
      return {
        ok: false,
        retryable: false,
        error: 'no WhatsApp access token configured for this business',
      };
    }
    logger.info('demo send (not delivered)', { to, type: payload?.type });
    return { ok: true, demo: true };
  }

  try {
    const res = await fetch(`${config.waBaseUrl}/${phoneNumberId}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${auth}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });

    const raw = await res.text().catch(() => '');

    if (!res.ok) {
      const retryable = res.status === 429 || res.status >= 500;
      return { ok: false, retryable, error: `graph ${res.status}: ${raw.slice(0, 300)}` };
    }

    let wamid = null;
    try {
      wamid = JSON.parse(raw)?.messages?.[0]?.id ?? null;
    } catch {
      /* Meta returned 200 with an unexpected body - treat as sent */
    }
    return { ok: true, wamid };
  } catch (err) {
    // timeouts / DNS / connection resets are always worth retrying
    return { ok: false, retryable: true, error: err?.message || String(err) };
  }
}
