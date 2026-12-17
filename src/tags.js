// Business-scoped contact tags used for light CRM segmentation and targeted
// broadcast campaigns. Tags are stored normalised (lowercase, single spaces)
// so "VIP" and "vip" cannot split an audience.
import db from './db-async.js';

export const MAX_TAGS_PER_CONTACT = 20;
export const MAX_BROADCAST_TAG_FILTERS = 20;

const TAG_RE = /^[\p{L}\p{N}][\p{L}\p{N} _-]{0,39}$/u;

export function normalizeTag(value) {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

/**
 * Validate an untrusted tag list (JSON body or form data).
 * Empty strings are ignored so "vip, repeat," from a text input is not an error.
 * @returns {{tags: string[]} | {error: string}}
 */
export function parseTagList(value, { max = MAX_TAGS_PER_CONTACT } = {}) {
  if (value === undefined || value === null) return { tags: [] };
  if (!Array.isArray(value)) return { error: 'tags must be an array of strings' };

  const seen = new Set();
  for (const raw of value) {
    if (typeof raw !== 'string') return { error: 'each tag must be a string' };
    const tag = normalizeTag(raw);
    if (!tag) continue;
    if (!TAG_RE.test(tag)) {
      return { error: 'tags may contain letters, numbers, spaces, dashes and underscores (max 40 chars)' };
    }
    seen.add(tag);
  }

  const tags = [...seen];
  if (tags.length > max) return { error: `at most ${max} tags are allowed` };
  return { tags };
}

export async function getContactTags(businessId, phone) {
  const rows = await db
    .prepare('select tag from contact_tags where business_id=? and phone=? order by tag')
    .all(businessId, String(phone));
  return rows.map((row) => row.tag);
}

/** Replace every tag on one contact in a single transaction. */
export async function setContactTags(businessId, phone, tags) {
  const now = Date.now();
  await db.transaction(async () => {
    await db.prepare('delete from contact_tags where business_id=? and phone=?').run(businessId, String(phone));
    const insert = db.prepare(
      'insert into contact_tags(business_id,phone,tag,created_at) values(?,?,?,?) on conflict do nothing',
    );
    for (const tag of tags) await insert.run(businessId, String(phone), tag, now);
  })();
  return getContactTags(businessId, phone);
}

/** Every tag used by this business, with total and reachable contact counts. */
export async function listTags(businessId) {
  const rows = await db
    .prepare(
      `select t.tag,
              count(*) as contacts,
              sum(case when c.opted_out=0 and c.last_inbound_at is not null then 1 else 0 end) as reachable
       from contact_tags t
       join contacts c on c.business_id=t.business_id and c.phone=t.phone
       where t.business_id=?
       group by t.tag
       order by t.tag`,
    )
    .all(businessId);
  return rows.map((row) => ({
    tag: row.tag,
    contacts: Number(row.contacts) || 0,
    reachable: Number(row.reachable) || 0,
  }));
}

/** Tags grouped by phone, for decorating a page of contacts in one query. */
export async function tagsByPhone(businessId, phones) {
  const out = new Map();
  if (!phones.length) return out;
  const placeholders = phones.map(() => '?').join(',');
  const rows = await db
    .prepare(
      `select phone, tag from contact_tags
       where business_id=? and phone in (${placeholders}) order by tag`,
    )
    .all(businessId, ...phones);
  for (const row of rows) {
    const list = out.get(row.phone);
    if (list) list.push(row.tag);
    else out.set(row.phone, [row.tag]);
  }
  return out;
}

/** Reachable, opted-in contacts carrying any of the given tags (OR semantics). */
export async function phonesWithTags(businessId, tags) {
  if (!tags.length) return [];
  const placeholders = tags.map(() => '?').join(',');
  const rows = await db
    .prepare(
      `select distinct c.phone
       from contacts c
       join contact_tags t on t.business_id=c.business_id and t.phone=c.phone
       where c.business_id=? and c.opted_out=0 and c.last_inbound_at is not null
         and t.tag in (${placeholders})
       order by c.phone`,
    )
    .all(businessId, ...tags);
  return rows.map((row) => row.phone);
}
