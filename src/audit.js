// Lightweight business-scoped audit trail for account and data mutations.
// Never store secrets (passwords, tokens, API keys) in `detail`.

export function clientIp(req) {
  const forwarded = req.get?.('x-forwarded-for');
  if (forwarded) {
    // A client can send its own X-Forwarded-For, and the proxy appends the
    // real peer address to it: only the LAST entry is trustworthy. Taking the
    // first would let anyone rotate a fake IP past the per-IP rate limits and
    // poison the audit log. (Single trusted proxy hop, as in docker-compose.)
    const hops = forwarded.split(',').map((hop) => hop.trim()).filter(Boolean);
    if (hops.length) return hops[hops.length - 1].slice(0, 100);
  }
  const ip = req.ip || req.socket?.remoteAddress || null;
  return ip ? String(ip).slice(0, 100) : null;
}

export function actorFrom(req) {
  if (req.auth?.kind === 'admin') return { actorType: 'admin', actorId: null };
  if (req.auth?.kind === 'user') return { actorType: 'user', actorId: req.auth.user.id };
  return { actorType: 'system', actorId: null };
}

export async function logAudit(
  db,
  req,
  { businessId = null, action, entity = null, entityId = null, detail = null, actor = null },
) {
  try {
    const resolved = actor ?? actorFrom(req);
    const serialized =
      detail === null || detail === undefined
        ? null
        : (typeof detail === 'string' ? detail : JSON.stringify(detail)).slice(0, 2000);
    await db.prepare(
      'insert into audit_log(business_id, actor_type, actor_id, action, entity, entity_id, detail, ip, ts) values(?,?,?,?,?,?,?,?,?)',
    ).run(
      businessId,
      resolved.actorType,
      resolved.actorId,
      action,
      entity,
      entityId === null || entityId === undefined ? null : String(entityId).slice(0, 100),
      serialized,
      clientIp(req),
      Date.now(),
    );
  } catch {
    // Audit failures must never break the business operation.
  }
}
