import { config } from './config.js';

const TIMEOUT_MS = Number(process.env.OLLAMA_TIMEOUT_MS) || 30_000;
const VALID_INTENTS = new Set(['book', 'cancel', 'list', 'reschedule', 'faq', 'greeting', 'other']);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function requestOnce(body) {
  const res = await fetch(`${config.ollamaHost}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    const err = new Error(`Ollama error ${res.status}${detail ? `: ${detail.slice(0, 200)}` : ''}`);
    err.status = res.status;
    throw err;
  }
  const data = await res.json();
  const content = data?.message?.content;
  if (typeof content !== 'string' || !content.trim()) throw new Error('Ollama returned an empty response');
  return content.trim();
}

/**
 * Chat completion against Ollama.
 * - hard timeout (a hung model must never wedge a customer conversation)
 * - one retry on network/timeout/5xx, no retry on 4xx (bad model name etc.)
 * - explicit num_ctx so long histories can't silently truncate the system prompt
 */
export async function chat(model, messages, json = false) {
  const body = {
    model,
    messages,
    stream: false,
    keep_alive: process.env.OLLAMA_KEEP_ALIVE || '30m',
    ...(json ? { format: 'json' } : {}),
    options: {
      temperature: json ? 0 : 0.4,
      num_ctx: Number(process.env.OLLAMA_NUM_CTX) || 4096,
      num_predict: json ? 120 : 300,
    },
  };

  let lastError;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      return await requestOnce(body);
    } catch (err) {
      lastError = err;
      const retryable = !err.status || err.status >= 500 || err.status === 429;
      if (attempt === 2 || !retryable) break;
      await sleep(400 * attempt);
    }
  }
  throw lastError;
}

/** Strip ```json fences some small models add despite format:json. */
function parseJson(text) {
  const cleaned = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  const slice = start >= 0 && end > start ? cleaned.slice(start, end + 1) : cleaned;
  return JSON.parse(slice);
}

export async function classify(model, text) {
  try {
    const out = await chat(
      model,
      [
        {
          role: 'system',
          content:
            'Classify the customer message. Reply with JSON only: ' +
            '{"intent":"book|cancel|list|reschedule|faq|greeting|other"}. ' +
            'book=wants an appointment; cancel=cancel a booking; list=asks about their own bookings; ' +
            'reschedule=wants to move an existing booking; faq=question about the business (price, hours, location, services); ' +
            'greeting=hello.',
        },
        { role: 'user', content: text },
      ],
      true,
    );
    const intent = String(parseJson(out).intent || 'other').toLowerCase();
    return VALID_INTENTS.has(intent) ? intent : 'other';
  } catch {
    return 'other';
  }
}
