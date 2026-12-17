// URL-safe public identifiers for businesses (used by /chat/<slug>).

export function slugify(value) {
  const base = String(value ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
    .replace(/-+$/g, '');
  return base || 'business';
}

/** Return a slug that is not used by any other business row (async data layer). */
export async function uniqueSlug(db, name, excludeId = null, extraSuffix = '') {
  const root = slugify(`${name ?? ''}${extraSuffix ? ` ${extraSuffix}` : ''}`);
  const taken = db.prepare('select 1 from businesses where slug=? and id<>? limit 1');
  if (!(await taken.get(root, excludeId ?? -1))) return root;
  for (let i = 2; i < 500; i += 1) {
    const candidate = `${root}-${i}`;
    if (!(await taken.get(candidate, excludeId ?? -1))) return candidate;
  }
  return `${root}-${Date.now().toString(36)}`;
}
