// Knowledge base (retrieval-augmented answers without an LLM) and automatic
// handoff to the team inbox when confidence is too low.
import db from './db-async.js';
import { metrics } from './metrics.js';

export const DEFAULT_CONFIDENCE = 0.45;
const STOPWORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'but', 'if', 'then', 'so', 'of', 'to', 'in', 'on', 'at', 'by',
  'for', 'with', 'from', 'as', 'is', 'are', 'was', 'were', 'be', 'been', 'am', 'do', 'does', 'did',
  'have', 'has', 'had', 'can', 'could', 'would', 'should', 'will', 'shall', 'may', 'might', 'i',
  'me', 'my', 'we', 'our', 'you', 'your', 'it', 'its', 'this', 'that', 'these', 'those', 'what',
  'when', 'where', 'which', 'who', 'whom', 'how', 'why', 'much', 'many', 'about', 'please', 'hi',
  'hello', 'hey', 'there', 'any', 'some', 'just', 'also', 'very', 'get', 'got',
]);

/** Lowercase, strip simple plurals/gerunds, drop stopwords. Keeps retrieval deterministic. */
export function tokenize(text) {
  return String(text ?? '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length >= 2 && !STOPWORDS.has(word))
    .map((word) => {
      if (word.length > 4 && word.endsWith('ies')) return `${word.slice(0, -3)}y`;
      if (word.length > 4 && word.endsWith('ing')) return word.slice(0, -3);
      if (word.length > 3 && word.endsWith('s') && !word.endsWith('ss')) return word.slice(0, -1);
      return word;
    });
}

export function confidenceThreshold(env = process.env) {
  const raw = Number(env.RAG_CONFIDENCE_THRESHOLD);
  return Number.isFinite(raw) && raw > 0 && raw <= 1 ? raw : DEFAULT_CONFIDENCE;
}

function parseKeywords(raw) {
  if (Array.isArray(raw)) return raw;
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed;
  } catch {
    /* stored as comma-separated text */
  }
  return String(raw)
    .split(/[,;\n]+/)
    .map((value) => value.trim())
    .filter(Boolean);
}

export function normalizeKeywords(raw) {
  const list = parseKeywords(raw)
    .map((value) => String(value).trim().toLowerCase())
    .filter(Boolean);
  return [...new Set(list)];
}

export function presentKnowledge(row) {
  if (!row) return null;
  return { ...row, keywords: parseKeywords(row.keywords) };
}

export function validateKnowledge(input, { partial = false } = {}) {
  const out = {};
  if (!partial || input.question !== undefined) {
    const question = String(input.question ?? '').trim();
    if (!question || question.length > 300) return { error: 'question must be 1-300 characters' };
    out.question = question;
  }
  if (!partial || input.answer !== undefined) {
    const answer = String(input.answer ?? '').trim();
    if (!answer || answer.length > 2000) return { error: 'answer must be 1-2000 characters' };
    out.answer = answer;
  }
  if (!partial || input.keywords !== undefined) {
    const keywords = normalizeKeywords(input.keywords);
    if (keywords.length > 20) return { error: 'at most 20 keywords are allowed' };
    if (keywords.some((keyword) => keyword.length > 40)) return { error: 'each keyword must be at most 40 characters' };
    out.keywords = JSON.stringify(keywords);
  }
  return { value: out };
}

export async function listKnowledge(businessId) {
  const rows = await db
    .prepare('select * from knowledge_entries where business_id=? order by id desc')
    .all(businessId);
  return rows.map(presentKnowledge);
}

export async function getKnowledge(businessId, id) {
  return presentKnowledge(
    await db.prepare('select * from knowledge_entries where id=? and business_id=?').get(id, businessId),
  );
}

export async function createKnowledge(businessId, value) {
  const now = Date.now();
  const result = await db
    .prepare(
      'insert into knowledge_entries(business_id,question,answer,keywords,created_at,updated_at) values(?,?,?,?,?,?) returning id',
    )
    .run(businessId, value.question, value.answer, value.keywords ?? '[]', now, now);
  return Number(result.lastInsertRowid);
}

export async function updateKnowledge(businessId, id, value) {
  const existing = await db
    .prepare('select * from knowledge_entries where id=? and business_id=?')
    .get(id, businessId);
  if (!existing) return { notFound: true };
  await db
    .prepare(
      'update knowledge_entries set question=?, answer=?, keywords=?, updated_at=? where id=? and business_id=?',
    )
    .run(
      value.question ?? existing.question,
      value.answer ?? existing.answer,
      value.keywords ?? existing.keywords ?? '[]',
      Date.now(),
      id,
      businessId,
    );
  return { ok: true };
}

export async function deleteKnowledge(businessId, id) {
  const changed = (
    await db.prepare('delete from knowledge_entries where id=? and business_id=?').run(id, businessId)
  ).changes;
  return changed > 0;
}

/**
 * Score every entry against the query. Each query token contributes 3 for a
 * keyword hit, 2 for a question hit, 1 for an answer hit; confidence is the
 * score divided by 3 * token count (so it is 0..1 and comparable across queries).
 */
export async function retrieveKnowledge(businessId, query, { limit = 3 } = {}) {
  const queryTokens = [...new Set(tokenize(query))];
  if (!queryTokens.length) return { matches: [], best: null, confidence: 0, tokens: [] };
  const entries = await db.prepare('select * from knowledge_entries where business_id=?').all(businessId);
  const scored = entries
    .map((row) => {
      const keywords = new Set(tokenize(parseKeywords(row.keywords).join(' ')));
      const question = new Set(tokenize(row.question));
      const answer = new Set(tokenize(row.answer));
      let score = 0;
      for (const token of queryTokens) {
        if (keywords.has(token)) score += 3;
        else if (question.has(token)) score += 2;
        else if (answer.has(token)) score += 1;
      }
      return { entry: presentKnowledge(row), score, confidence: score / (3 * queryTokens.length) };
    })
    .filter((item) => item.score > 0)
    .sort((a, b) => b.confidence - a.confidence || a.entry.id - b.entry.id);
  const top = scored.slice(0, limit);
  return {
    matches: top,
    best: top[0]?.entry ?? null,
    confidence: top[0]?.confidence ?? 0,
    tokens: queryTokens,
  };
}

/**
 * Queue a conversation for a human: status becomes pending, the assignee is
 * kept, and an internal note records why. Never messages the customer.
 */
export async function handoffToHuman(businessId, customer, reason) {
  const now = Date.now();
  await db
    .prepare(
      `insert into conversation_state(business_id,customer,status,created_at,updated_at)
       values(?,?,'pending',?,?)
       on conflict(business_id,customer) do update set status='pending', updated_at=excluded.updated_at`,
    )
    .run(businessId, customer, now, now);
  await db
    .prepare(
      'insert into conversation_notes(business_id,customer,user_id,body,created_at) values(?,?,null,?,?)',
    )
    .run(businessId, customer, `Bot handoff: ${String(reason).slice(0, 300)}`, now);
  metrics.inc('bot_handoffs');
}
