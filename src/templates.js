// Template studio: validated local drafts, Meta submission and approval-status
// sync. Network calls only happen when the business has a WABA id and token;
// otherwise non-production environments simulate submission and production
// fails loudly instead of pretending a template is pending.
import db from './db-async.js';
import { config } from './config.js';
import { decryptSecret } from './secrets.js';

export const TEMPLATE_CATEGORIES = ['MARKETING', 'UTILITY', 'AUTHENTICATION'];
export const TEMPLATE_STATUSES = ['draft', 'pending', 'approved', 'rejected', 'paused', 'disabled'];
const EDITABLE_STATUSES = new Set(['draft', 'rejected']);

const NAME_RE = /^[a-z][a-z0-9_]{0,511}$/;
const LANG_RE = /^[a-z]{2,3}(?:_[A-Z]{2})?$/;
const PLACEHOLDER_RE = /\{\{\s*([^{}]*?)\s*\}\}/g;
const BUTTON_TYPES = ['QUICK_REPLY', 'URL', 'PHONE_NUMBER'];

const STATUS_MAP = {
  APPROVED: 'approved',
  REJECTED: 'rejected',
  PENDING: 'pending',
  PAUSED: 'paused',
  DISABLED: 'disabled',
  DELETED: 'disabled',
  draft: 'draft',
  approved: 'approved',
  rejected: 'rejected',
  pending: 'pending',
  paused: 'paused',
  disabled: 'disabled',
};

export function mapMetaStatus(status) {
  return STATUS_MAP[String(status ?? '').toUpperCase()] ?? 'pending';
}

function parseJsonArray(raw) {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/** Shape a DB row for API/dashboard consumers. */
export function presentTemplate(row) {
  if (!row) return null;
  return {
    ...row,
    buttons: parseJsonArray(row.buttons),
    examples: parseJsonArray(row.examples),
  };
}

export async function listTemplates(businessId) {
  const rows = await db
    .prepare('select * from message_templates where business_id=? order by id desc')
    .all(businessId);
  return rows.map(presentTemplate);
}

export async function getTemplate(businessId, id) {
  return presentTemplate(
    await db.prepare('select * from message_templates where id=? and business_id=?').get(id, businessId),
  );
}

/**
 * Validate a template draft (API body). Returns normalised fields or an error.
 * Body placeholders must be sequential {{1}}..{{n}}, max 10.
 */
export function validateTemplate(input, { partial = false } = {}) {
  const out = {};

  if (!partial || input.name !== undefined) {
    const name = String(input.name ?? '').trim();
    if (!NAME_RE.test(name)) {
      return { error: 'name must be lowercase letters, digits and underscores, starting with a letter (max 512)' };
    }
    out.name = name;
  }
  if (!partial || input.language !== undefined) {
    const language = String(input.language ?? 'en_US').trim() || 'en_US';
    if (!LANG_RE.test(language)) return { error: 'language must look like en_US' };
    out.language = language;
  }
  if (!partial || input.category !== undefined) {
    const category = String(input.category ?? 'MARKETING').trim().toUpperCase();
    if (!TEMPLATE_CATEGORIES.includes(category)) {
      return { error: `category must be one of ${TEMPLATE_CATEGORIES.join(', ')}` };
    }
    out.category = category;
  }
  if (!partial || input.body !== undefined || input.body_text !== undefined) {
    const body = String(input.body ?? input.body_text ?? '').trim();
    if (!body || body.length > 1024) return { error: 'body must be 1-1024 characters' };
    const found = [];
    let match;
    PLACEHOLDER_RE.lastIndex = 0;
    while ((match = PLACEHOLDER_RE.exec(body))) {
      const label = match[1];
      if (!/^[1-9]\d?$/.test(label)) return { error: 'body variables must be numbered {{1}}, {{2}}, ...' };
      found.push(Number(label));
    }
    const max = found.length ? Math.max(...found) : 0;
    if (max > 10) return { error: 'a template body can use at most 10 variables' };
    const expected = new Set(Array.from({ length: max }, (_, i) => i + 1));
    const actual = new Set(found);
    for (const n of expected) {
      if (!actual.has(n)) return { error: `body variables must be sequential: {{${n}}} is missing` };
    }
    // Reject stray braces like {{name}} or {{}} that Meta will not render.
    const leftover = body.replace(PLACEHOLDER_RE, '');
    if (/\{\{|\}\}/.test(leftover)) return { error: 'body contains an unsupported placeholder' };
    out.body_text = body;
    out.param_count = max;
  }
  if (!partial || input.header !== undefined || input.header_text !== undefined) {
    const header = String(input.header ?? input.header_text ?? '').trim();
    if (header.length > 60) return { error: 'header must be at most 60 characters' };
    if (/\{\{|\}\}/.test(header)) return { error: 'header variables are not supported in the studio; use body variables' };
    out.header_text = header || null;
  }
  if (!partial || input.footer !== undefined || input.footer_text !== undefined) {
    const footer = String(input.footer ?? input.footer_text ?? '').trim();
    if (footer.length > 60) return { error: 'footer must be at most 60 characters' };
    if (/\{\{|\}\}/.test(footer)) return { error: 'footer cannot contain variables' };
    out.footer_text = footer || null;
  }
  if (!partial || input.buttons !== undefined) {
    const raw = input.buttons ?? [];
    if (!Array.isArray(raw) || raw.length > 10) return { error: 'buttons must be an array of at most 10 items' };
    const buttons = [];
    let quickReplies = 0;
    let urls = 0;
    let phones = 0;
    for (const button of raw) {
      const type = String(button?.type ?? 'QUICK_REPLY').trim().toUpperCase();
      if (!BUTTON_TYPES.includes(type)) return { error: 'button type must be QUICK_REPLY, URL or PHONE_NUMBER' };
      const text = String(button?.text ?? '').trim();
      if (!text || text.length > 25) return { error: 'button text must be 1-25 characters' };
      if (type === 'QUICK_REPLY') {
        quickReplies += 1;
        buttons.push({ type, text });
      } else if (type === 'URL') {
        urls += 1;
        const url = String(button?.url ?? '').trim();
        if (!/^https:\/\/[^\s]+$/i.test(url) || url.length > 2000) {
          return { error: 'URL buttons need an https:// link' };
        }
        buttons.push({ type, text, url });
      } else {
        phones += 1;
        const phone = String(button?.phone_number ?? button?.phone ?? '').trim();
        if (!/^\+?[0-9][0-9 ()\-]{4,24}$/.test(phone)) return { error: 'phone buttons need a valid phone number' };
        buttons.push({ type, text, phone_number: phone });
      }
    }
    if (urls > 2) return { error: 'at most 2 URL buttons are allowed' };
    if (phones > 1) return { error: 'at most 1 phone button is allowed' };
    if (quickReplies && (urls || phones)) return { error: 'quick-reply buttons cannot be mixed with URL or phone buttons' };
    out.buttons = buttons;
  }
  if (!partial || input.examples !== undefined) {
    const raw = input.examples;
    let examples = [];
    if (Array.isArray(raw)) examples = raw.map((value) => String(value ?? '').trim()).filter(Boolean);
    else if (typeof raw === 'string') {
      examples = raw
        .split(/\r?\n/)
        .map((value) => value.trim())
        .filter(Boolean);
    }
    if (examples.length > 10) return { error: 'at most 10 example values' };
    if (examples.some((value) => value.length > 200)) return { error: 'example values must be at most 200 characters' };
    out.examples = examples;
  }

  return { value: out };
}

/** Build the Meta message_templates payload from a stored draft. */
export function componentsForMeta(template) {
  const components = [];
  if (template.header_text) components.push({ type: 'HEADER', format: 'TEXT', text: template.header_text });
  const body = { type: 'BODY', text: template.body_text };
  const count = template.param_count ?? maxPlaceholder(template.body_text);
  if (count > 0) {
    const examples = Array.isArray(template.buttons) ? template.examples : parseJsonArray(template.examples);
    const samples = Array.from({ length: count }, (_, i) => String(examples?.[i] ?? `example${i + 1}`));
    body.example = { body_text: [samples] };
  }
  components.push(body);
  if (template.footer_text) components.push({ type: 'FOOTER', text: template.footer_text });
  const buttons = Array.isArray(template.buttons) ? template.buttons : parseJsonArray(template.buttons);
  if (buttons.length) {
    components.push({
      type: 'BUTTONS',
      buttons: buttons.map((button) =>
        button.type === 'URL'
          ? { type: 'URL', text: button.text, url: button.url }
          : button.type === 'PHONE_NUMBER'
            ? { type: 'PHONE_NUMBER', text: button.text, phone_number: button.phone_number }
            : { type: 'QUICK_REPLY', text: button.text },
      ),
    });
  }
  return components;
}

export function maxPlaceholder(body) {
  let max = 0;
  let match;
  const re = /\{\{\s*([1-9]\d?)\s*\}\}/g;
  while ((match = re.exec(String(body ?? '')))) max = Math.max(max, Number(match[1]));
  return max;
}

export async function insertTemplate(businessId, draft, userId = null) {
  const now = Date.now();
  const params = [
    businessId,
    draft.name,
    draft.language,
    draft.category,
    draft.header_text ?? null,
    draft.body_text,
    draft.footer_text ?? null,
    JSON.stringify(draft.buttons ?? []),
    JSON.stringify(draft.examples ?? []),
    maxPlaceholder(draft.body_text),
    userId,
    now,
    now,
  ];
  try {
    const result = await db
      .prepare(
        `insert into message_templates(business_id,name,language,category,header_text,body_text,footer_text,buttons,examples,param_count,created_by,created_at,updated_at)
         values(?,?,?,?,?,?,?,?,?,?,?,?,?) returning id`,
      )
      .run(...params);
    return { id: Number(result.lastInsertRowid) };
  } catch (err) {
    if (err.code === '23505' || String(err.message).includes('UNIQUE')) {
      return { error: 'a template with this name and language already exists' };
    }
    throw err;
  }
}

export async function updateTemplate(businessId, id, draft) {
  const existing = await db.prepare('select * from message_templates where id=? and business_id=?').get(id, businessId);
  if (!existing) return { notFound: true };
  if (!EDITABLE_STATUSES.has(existing.status)) {
    return { error: `only draft or rejected templates can be edited (this one is ${existing.status})` };
  }
  const next = {
    name: draft.name ?? existing.name,
    language: draft.language ?? existing.language,
    category: draft.category ?? existing.category,
    header_text: draft.header_text !== undefined ? draft.header_text : existing.header_text,
    body_text: draft.body_text ?? existing.body_text,
    footer_text: draft.footer_text !== undefined ? draft.footer_text : existing.footer_text,
    buttons: draft.buttons !== undefined ? draft.buttons : parseJsonArray(existing.buttons),
    examples: draft.examples !== undefined ? draft.examples : parseJsonArray(existing.examples),
  };
  try {
    await db.prepare(
      `update message_templates
       set name=?, language=?, category=?, header_text=?, body_text=?, footer_text=?, buttons=?, examples=?,
           param_count=?, status='draft', rejected_reason=null, updated_at=?
       where id=? and business_id=?`,
    ).run(
      next.name,
      next.language,
      next.category,
      next.header_text,
      next.body_text,
      next.footer_text,
      JSON.stringify(next.buttons ?? []),
      JSON.stringify(next.examples ?? []),
      maxPlaceholder(next.body_text),
      Date.now(),
      id,
      businessId,
    );
  } catch (err) {
    if (err.code === '23505' || String(err.message).includes('UNIQUE')) {
      return { error: 'a template with this name and language already exists' };
    }
    throw err;
  }
  return { ok: true };
}

export async function deleteTemplate(businessId, id) {
  const existing = await db.prepare('select * from message_templates where id=? and business_id=?').get(id, businessId);
  if (!existing) return { notFound: true };
  if (!EDITABLE_STATUSES.has(existing.status)) {
    return { error: `only draft or rejected templates can be deleted (this one is ${existing.status})` };
  }
  await db.prepare('delete from message_templates where id=? and business_id=?').run(id, businessId);
  return { ok: true };
}

function credentialsFor(business) {
  const wabaId = business.wa_waba_id || '';
  // Tenant tokens are encrypted at rest; fail closed when present but unreadable.
  const tenantToken = business.wa_token ? decryptSecret(business.wa_token) : null;
  const token = business.wa_token ? tenantToken || '' : config.waToken || '';
  return { wabaId, token };
}

/**
 * Submit a draft to Meta. Without credentials: simulated in non-production and
 * an explicit 503 in production so nobody mistakes it for a real submission.
 */
export async function submitTemplate(business, id, { isProd = config.isProd } = {}) {
  const row = await db.prepare('select * from message_templates where id=? and business_id=?').get(id, business.id);
  if (!row) return { status: 404, error: 'not found' };
  if (!EDITABLE_STATUSES.has(row.status)) {
    return { status: 409, error: `template is already ${row.status}` };
  }
  const template = presentTemplate(row);
  const { wabaId, token } = credentialsFor(business);

  if (!wabaId || !token) {
    if (isProd) {
      return { status: 503, error: 'WhatsApp WABA id and access token are required to submit templates' };
    }
    const now = Date.now();
    await db.prepare(
      "update message_templates set status='pending', submitted_at=?, updated_at=?, rejected_reason=null where id=?",
    ).run(now, now, id);
    return { status: 200, simulated: true, template: await getTemplate(business.id, id) };
  }

  const body = {
    name: template.name,
    language: template.language,
    category: template.category,
    components: componentsForMeta(template),
  };
  let res;
  try {
    res = await fetch(`${config.waBaseUrl}/${encodeURIComponent(wabaId)}/message_templates`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
  } catch (err) {
    return { status: 502, error: `Meta request failed: ${err.message}` };
  }
  const text = await res.text().catch(() => '');
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  if (!res.ok) {
    const reason = json?.error?.error_user_msg || json?.error?.message || text.slice(0, 300) || `HTTP ${res.status}`;
    return { status: res.status === 400 ? 422 : 502, error: `Meta rejected the submission: ${reason}` };
  }
  const now = Date.now();
  const status = mapMetaStatus(json?.status ?? 'PENDING');
  await db.prepare(
    'update message_templates set status=?, meta_template_id=?, submitted_at=?, rejected_reason=null, updated_at=? where id=?',
  ).run(status, json?.id ? String(json.id) : null, now, now, id);
  return { status: 200, template: await getTemplate(business.id, id) };
}

/** Pull approval statuses from Meta for every template of this WABA. */
export async function syncTemplates(business, { isProd = config.isProd } = {}) {
  const { wabaId, token } = credentialsFor(business);
  if (!wabaId || !token) {
    if (isProd) {
      return { status: 503, error: 'WhatsApp WABA id and access token are required to sync templates' };
    }
    return { status: 200, simulated: true, updated: 0, templates: await listTemplates(business.id) };
  }
  const url = `${config.waBaseUrl}/${encodeURIComponent(wabaId)}/message_templates?fields=id,name,language,status,category,rejected_reason&limit=100`;
  let res;
  try {
    res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(15_000),
    });
  } catch (err) {
    return { status: 502, error: `Meta request failed: ${err.message}` };
  }
  const text = await res.text().catch(() => '');
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  if (!res.ok) {
    return { status: 502, error: `Meta template sync failed: ${json?.error?.message ?? text.slice(0, 300)}` };
  }
  const remote = Array.isArray(json?.data) ? json.data : [];
  const local = await db.prepare('select * from message_templates where business_id=?').all(business.id);
  const byKey = new Map(remote.map((item) => [`${item.name}|${item.language}`, item]));
  const byId = new Map(remote.map((item) => [String(item.id), item]));
  let updated = 0;
  const now = Date.now();
  for (const row of local) {
    const match = byId.get(String(row.meta_template_id ?? '')) ?? byKey.get(`${row.name}|${row.language}`);
    if (!match) continue;
    const status = mapMetaStatus(match.status);
    const reason = match.rejected_reason ?? null;
    if (status !== row.status || reason !== row.rejected_reason || String(match.id) !== String(row.meta_template_id ?? '')) {
      await db.prepare(
        'update message_templates set status=?, meta_template_id=?, rejected_reason=?, updated_at=? where id=?',
      ).run(status, String(match.id), reason, now, row.id);
      updated += 1;
    }
  }
  return { status: 200, updated, templates: await listTemplates(business.id) };
}

/** Apply a Meta message_template_status_update webhook event. */
export async function applyTemplateStatusEvent(value) {
  if (!value || typeof value !== 'object') return false;
  const metaId = value.message_template_id ? String(value.message_template_id) : null;
  const name = value.message_template_name ? String(value.message_template_name) : null;
  const language = value.message_template_language ? String(value.message_template_language) : null;
  const status = mapMetaStatus(value.event ?? value.status);
  const reason = value.reason ? String(value.reason).slice(0, 500) : null;
  let row = metaId
    ? await db.prepare('select * from message_templates where meta_template_id=?').get(metaId)
    : null;
  if (!row && name && language) {
    row = await db.prepare('select * from message_templates where name=? and language=? order by id desc').get(name, language);
  }
  if (!row) return false;
  await db.prepare(
    'update message_templates set status=?, meta_template_id=coalesce(?, meta_template_id), rejected_reason=?, updated_at=? where id=?',
  ).run(status, metaId, reason, Date.now(), row.id);
  return true;
}
