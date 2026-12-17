// Keyword-triggered auto-reply flows. Deterministic (no LLM): owners define
// trigger phrases, reply steps and optional quick-reply buttons. A button tap
// arrives as its title text, which can trigger another flow by keyword.
import db from './db-async.js';
import { tokenize } from './knowledge.js';

export function normalizeKeywords(raw) {
  const list = Array.isArray(raw)
    ? raw
    : String(raw ?? '')
        .split(/[,;\n]+/)
        .map((value) => value.trim());
  return [
    ...new Set(
      list
        .map((value) => String(value).trim().toLowerCase().replace(/\s+/g, ' '))
        .filter(Boolean),
    ),
  ];
}

function parseJson(raw, fallback) {
  try {
    const parsed = JSON.parse(raw);
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

export function presentFlow(row) {
  if (!row) return null;
  return {
    ...row,
    active: Boolean(row.active),
    keywords: parseJson(row.keywords, []),
    steps: parseJson(row.steps, []),
  };
}

export function validateFlow(input, { partial = false } = {}) {
  const out = {};
  if (!partial || input.name !== undefined) {
    const name = String(input.name ?? '').trim();
    if (!name || name.length > 80) return { error: 'name must be 1-80 characters' };
    out.name = name;
  }
  if (!partial || input.keywords !== undefined) {
    const keywords = normalizeKeywords(input.keywords);
    if (!keywords.length) return { error: 'add at least one trigger keyword' };
    if (keywords.length > 10) return { error: 'at most 10 trigger keywords are allowed' };
    if (keywords.some((keyword) => keyword.length > 60)) return { error: 'each keyword must be at most 60 characters' };
    out.keywords = JSON.stringify(keywords);
  }
  if (!partial || input.steps !== undefined) {
    const rawSteps = input.steps;
    if (!Array.isArray(rawSteps) || rawSteps.length < 1 || rawSteps.length > 5) {
      return { error: 'steps must be an array of 1-5 messages' };
    }
    const steps = [];
    for (const raw of rawSteps) {
      const body = String(raw?.body ?? raw?.text ?? '').trim();
      if (!body || body.length > 1000) return { error: 'each step body must be 1-1000 characters' };
      const rawButtons = Array.isArray(raw?.buttons) ? raw.buttons : [];
      if (rawButtons.length > 3) return { error: 'each step can have at most 3 buttons' };
      const buttons = [];
      for (const button of rawButtons) {
        const title = String(typeof button === 'string' ? button : (button?.title ?? button?.text ?? ''))
          .trim()
          .replace(/\s+/g, ' ');
        if (!title || title.length > 20) return { error: 'button titles must be 1-20 characters' };
        buttons.push(title);
      }
      steps.push(buttons.length ? { body, buttons } : { body });
    }
    out.steps = JSON.stringify(steps);
  }
  if (input.active !== undefined) out.active = input.active === false || input.active === 0 ? 0 : 1;
  else if (!partial) out.active = 1;
  return { value: out };
}

export async function listFlows(businessId) {
  const rows = await db
    .prepare('select * from bot_flows where business_id=? order by id desc')
    .all(businessId);
  return rows.map(presentFlow);
}

export async function getFlow(businessId, id) {
  return presentFlow(
    await db.prepare('select * from bot_flows where id=? and business_id=?').get(id, businessId),
  );
}

export async function createFlow(businessId, value) {
  const now = Date.now();
  const result = await db
    .prepare(
      'insert into bot_flows(business_id,name,keywords,steps,active,created_at,updated_at) values(?,?,?,?,?,?,?) returning id',
    )
    .run(businessId, value.name, value.keywords, value.steps, value.active ?? 1, now, now);
  return Number(result.lastInsertRowid);
}

export async function updateFlow(businessId, id, value) {
  const existing = await db.prepare('select * from bot_flows where id=? and business_id=?').get(id, businessId);
  if (!existing) return { notFound: true };
  await db
    .prepare(
      'update bot_flows set name=?, keywords=?, steps=?, active=?, updated_at=? where id=? and business_id=?',
    )
    .run(
      value.name ?? existing.name,
      value.keywords ?? existing.keywords,
      value.steps ?? existing.steps,
      value.active ?? existing.active,
      Date.now(),
      id,
      businessId,
    );
  return { ok: true };
}

export async function deleteFlow(businessId, id) {
  return (
    (await db.prepare('delete from bot_flows where id=? and business_id=?').run(id, businessId)).changes > 0
  );
}

/** True when every word of the trigger phrase appears in the message. */
function triggerMatches(keyword, text) {
  const trigger = tokenize(keyword);
  if (!trigger.length) return String(keyword).trim().toLowerCase() === String(text).trim().toLowerCase();
  const words = new Set(tokenize(text));
  return trigger.every((token) => words.has(token));
}

/**
 * Find the active flow whose keyword best matches the message. Longest keyword
 * (by token count) wins so "opening hours" beats "hours".
 */
export async function matchFlow(businessId, text) {
  const flows = await db.prepare('select * from bot_flows where business_id=? and active=1 order by id').all(businessId);
  let best = null;
  let bestScore = 0;
  for (const row of flows) {
    const flow = presentFlow(row);
    for (const keyword of flow.keywords) {
      if (!triggerMatches(keyword, text)) continue;
      const score = tokenize(keyword).length || 1;
      if (score > bestScore) {
        bestScore = score;
        best = flow;
      }
    }
  }
  if (!best) return null;
  const bodies = best.steps.map((step) => step.body);
  const lastWithButtons = [...best.steps].reverse().find((step) => Array.isArray(step.buttons) && step.buttons.length);
  return {
    flow: best,
    body: bodies.join('\n\n'),
    buttons: lastWithButtons?.buttons ?? [],
  };
}
