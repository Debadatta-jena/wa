// Post-deploy smoke check against a running API.
//
//   npm start                       # terminal 1
//   npm run smoke                   # terminal 2
//   SMOKE_URL=https://bot.example.com npm run smoke   # against a deployment
//
// Read-only: it never sends messages or mutates bookings. Exits non-zero on the
// first failing check so it can gate a deploy.
const base = (process.env.SMOKE_URL || `http://127.0.0.1:${process.env.PORT || 3000}`).replace(/\/+$/, '');
const key = process.env.ADMIN_KEY || '';
const verifyToken = process.env.VERIFY_TOKEN || '';

let failures = 0;

function report(ok, label, detail = '') {
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${label}${detail ? ` - ${detail}` : ''}`);
  if (!ok) failures += 1;
}

async function call(path, { auth = true, raw = false } = {}) {
  const headers = auth && key ? { 'x-api-key': key } : {};
  const started = Date.now();
  const response = await fetch(base + path, { headers, redirect: 'manual' });
  const body = raw ? await response.text() : await response.text();
  return { status: response.status, headers: response.headers, body, ms: Date.now() - started };
}

async function json(path) {
  const result = await call(path);
  try {
    result.data = JSON.parse(result.body);
  } catch {
    result.data = null;
  }
  return result;
}

async function main() {
  console.log(`smoke: ${base}\n`);

  const health = await json('/healthz');
  report(health.status === 200 && health.data?.ok === true, 'GET /healthz', `${health.status} ${health.ms}ms`);

  const handshake = await call(
    `/webhook?hub.mode=subscribe&hub.verify_token=${encodeURIComponent(verifyToken)}&hub.challenge=smoke-ok`,
    { auth: false },
  );
  report(
    handshake.status === 200 && handshake.body.trim() === 'smoke-ok',
    'GET /webhook (Meta verify handshake)',
    String(handshake.status),
  );

  if (!key) {
    report(false, 'ADMIN_KEY is set', 'admin endpoints cannot be checked');
    return;
  }

  const list = await json('/admin/businesses?limit=1');
  report(list.status === 200 && Array.isArray(list.data), 'GET /admin/businesses');
  const business = Array.isArray(list.data) ? list.data[0] : null;

  if (!business) {
    report(false, 'a business exists', 'create one first: see README section 2');
    return;
  }
  console.log(`      business #${business.id} "${business.name}"`);

  const analytics = await json(`/admin/businesses/${business.id}/analytics?days=30`);
  const kpis = analytics.data?.kpis;
  report(
    analytics.status === 200 && kpis && Number.isFinite(kpis.revenue_cents),
    'GET .../analytics?days=30',
    kpis ? `revenue=${kpis.revenue_cents} bookings=${kpis.bookings} series=${analytics.data.series?.length}` : '',
  );

  const bookings = await call(`/admin/businesses/${business.id}/bookings.csv`);
  report(
    bookings.status === 200 && bookings.body.startsWith('id,customer,service,status,start_utc'),
    'GET .../bookings.csv',
    `${bookings.status} ${bookings.body.split('\r\n').length - 2} rows`,
  );

  const contacts = await call(`/admin/businesses/${business.id}/contacts.csv`);
  report(
    contacts.status === 200 && contacts.body.startsWith('phone,name,opted_out,tags'),
    'GET .../contacts.csv',
    `${contacts.status} ${contacts.body.split('\r\n').length - 2} rows`,
  );

  const calendar = await json(`/admin/businesses/${business.id}/calendar`);
  report(
    calendar.status === 200 && typeof calendar.data?.path === 'string',
    'GET .../calendar',
  );
  if (typeof calendar.data?.path === 'string') {
    const feed = await call(calendar.data.path, { auth: false });
    report(
      feed.status === 200 &&
        (feed.headers.get('content-type') || '').includes('text/calendar') &&
        feed.body.startsWith('BEGIN:VCALENDAR'),
      'GET /calendar/:id.ics (signed, public)',
      `${feed.status} ${(feed.body.match(/BEGIN:VEVENT/g) || []).length} events`,
    );
  }

  const headers = await call('/healthz', { auth: false });
  report(
    headers.headers.get('x-content-type-options') === 'nosniff' &&
      headers.headers.get('x-frame-options') === 'DENY' &&
      !headers.headers.get('x-powered-by'),
    'security headers',
  );

  if (typeof business.slug === 'string' && business.slug) {
    const profile = await call(`/public/businesses/${business.slug}`, { auth: false });
    const parsed = (() => {
      try {
        return JSON.parse(profile.body);
      } catch {
        return null;
      }
    })();
    report(
      profile.status === 200 && parsed?.slug === business.slug && parsed?.wa_token === undefined,
      'GET /public/businesses/:slug (public chat profile)',
      String(profile.status),
    );
  }

  const unauth = await fetch(`${base}/admin/businesses`);
  report(unauth.status === 401 || unauth.status === 403, 'admin routes reject missing key', String(unauth.status));
}

main()
  .catch((error) => {
    report(false, 'smoke run crashed', error instanceof Error ? error.message : String(error));
  })
  .finally(() => {
    console.log(`\n${failures === 0 ? 'all checks passed' : `${failures} check(s) failed`}`);
    // Set the code instead of process.exit(): exiting while fetch sockets are
    // still closing trips a libuv assertion on Windows.
    process.exitCode = failures === 0 ? 0 : 1;
  });
