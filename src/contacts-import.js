// CSV contact import and contact attributes for campaign personalisation.
import db from './db-async.js';
import { parseCsvTable } from './csv.js';
import { normalizePhone } from './whatsapp.js';
import { normalizeTag } from './tags.js';

const MAX_ROWS = 10000;
const MAX_ATTRIBUTES = 30;
const MAX_TAGS = 20;
const ATTR_KEY = /^[a-z][a-z0-9_]{0,39}$/;
const TAG_RE = /^[\p{L}\p{N}][\p{L}\p{N} _-]{0,39}$/u;
const RESERVED = new Set(['phone', 'name', 'tags', 'opt_in', 'opted_in', 'opt_out']);

const TRUTHY = new Set(['1', 'true', 'yes', 'y', 'on', 'opted_in', 'opt_in']);

export function parseAttributes(raw) {
  if (!raw) return {};
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export function contactVars(contact) {
  const attributes = parseAttributes(contact?.attributes);
  return {
    ...attributes,
    ...(contact?.name ? { name: contact.name } : {}),
    phone: contact?.phone ?? '',
  };
}

const VAR_RE = /\{\{\s*([a-z0-9_]+)\s*\}\}/g;

/** True when a template parameter list uses per-recipient {{column}} placeholders. */
export function hasTemplateVariables(params) {
  return (params ?? []).some((value) => /\{\{\s*[a-z0-9_]+\s*\}\}/.test(String(value)));
}

/**
 * Resolve {{column}} placeholders in template params from a contact's
 * variables (name, phone and imported CSV attributes). Unknown keys become an
 * empty string so a missing attribute never leaks a placeholder to a customer.
 */
export function resolveTemplateParams(params, vars) {
  return (params ?? []).map((value) =>
    String(value)
      .replace(VAR_RE, (_match, key) => String(vars?.[key] ?? '').trim())
      .trim()
      .slice(0, 1024),
  );
}

/**
 * Import contacts from a CSV with a header row. Requires a `phone` column;
 * `name`, `tags` (;-separated) and `opt_in` are recognised. Every other column
 * becomes a contact attribute usable as {{column}} in campaign templates.
 * Existing opt-outs are never cleared by an import.
 */
export async function importContacts(businessId, csvText, { maxCreate = Infinity } = {}) {
  let table;
  try {
    table = parseCsvTable(csvText, { maxRows: MAX_ROWS });
  } catch (err) {
    return { error: err.message };
  }
  if (!table.headers.includes('phone')) {
    return { error: 'CSV needs a header row with a phone column' };
  }
  if (!table.rows.length) return { error: 'CSV has no data rows' };

  const optInColumn = table.headers.includes('opt_in')
    ? 'opt_in'
    : table.headers.includes('opted_in')
      ? 'opted_in'
      : null;
  const attributeColumns = table.headers.filter(
    (header) => !RESERVED.has(header) && ATTR_KEY.test(header),
  );

  const now = Date.now();
  const result = {
    total: table.rows.length,
    created: 0,
    updated: 0,
    skipped: 0,
    tags_added: 0,
    attribute_columns: attributeColumns,
    errors: [],
  };
  const seen = new Set();

  const getExisting = db.prepare('select * from contacts where business_id=? and phone=?');
  const insertContact = db.prepare(
    'insert into contacts(business_id,phone,name,opted_out,attributes,created_at) values(?,?,?,0,?,?)',
  );
  const updateContact = db.prepare(
    "update contacts set name=coalesce(nullif(?,''), name), attributes=? where business_id=? and phone=?",
  );
  const insertTag = db.prepare(
    'insert into contact_tags(business_id,phone,tag,created_at) values(?,?,?,?) on conflict do nothing',
  );

  const fail = (rowNumber, reason) => {
    result.skipped += 1;
    if (result.errors.length < 25) result.errors.push({ row: rowNumber, reason });
  };

  const run = db.transaction(async () => {
    for (const [index, row] of table.rows.entries()) {
      const rowNumber = index + 2; // header is row 1
      if (optInColumn && !TRUTHY.has(String(row[optInColumn] ?? '').trim().toLowerCase())) {
        fail(rowNumber, 'not opted in');
        continue;
      }
      const phone = normalizePhone(row.phone);
      if (!/^\d{6,32}$/.test(phone)) {
        fail(rowNumber, 'invalid phone');
        continue;
      }
      if (seen.has(phone)) {
        fail(rowNumber, 'duplicate phone in CSV');
        continue;
      }
      seen.add(phone);

      const attributes = {};
      let attributeCount = 0;
      for (const column of attributeColumns) {
        if (attributeCount >= MAX_ATTRIBUTES) break;
        const value = String(row[column] ?? '').trim();
        if (!value) continue;
        attributes[column] = value.slice(0, 500);
        attributeCount += 1;
      }

      const name = String(row.name ?? '').trim().slice(0, 120);
      const existing = await getExisting.get(businessId, phone);
      if (existing) {
        const merged = { ...parseAttributes(existing.attributes), ...attributes };
        await updateContact.run(name, JSON.stringify(merged), businessId, phone);
        result.updated += 1;
      } else {
        if (result.created >= maxCreate) {
          fail(rowNumber, 'contact limit reached for the current plan');
          continue;
        }
        await insertContact.run(businessId, phone, name || null, JSON.stringify(attributes), now);
        result.created += 1;
      }

      const tags = [
        ...new Set(
          String(row.tags ?? '')
            .split(/[;|]/)
            .map(normalizeTag)
            .filter((tag) => tag && TAG_RE.test(tag)),
        ),
      ].slice(0, MAX_TAGS);
      for (const tag of tags) {
        result.tags_added += (await insertTag.run(businessId, phone, tag, now)).changes;
      }
    }
  });
  await run();

  return result;
}
