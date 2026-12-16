// Lightweight business-scoped audit trail for account and data mutations.
// Never store secrets (passwords, tokens, API keys) in `detail`.

export function clientIp(req) {
  const forwarded = req.get?.('x-forwarded-for');
  if (forwarded) return forwarded.split(',')[0].trim().slice(0, 100) || null;
  const ip = req.ip || req.socket?.remoteAddress || null;
  return ip ? String(ip).slice(0, 100) : null;
}

export function actorFrom(req) {
  if (req.auth?.kind === 'admin') return { actorType: 'admin', actorId: null };
  if (req.auth?.kind === 'user') return { actorType: 'user', actorId: req.auth.user.id };
  return { actorType: 'system', actorId: null };
}

export function logAudit(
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
    db.prepare(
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
