// Legacy data normalisation for PostgreSQL.
//
// SQLite has always repaired older databases on boot inside src/db.js (encrypt
// plaintext tenant secrets, carry over the old booking reminder flag, backfill
// public slugs and timestamps). PostgreSQL does not load that module, so the
// same idempotent repairs run here: from scripts/postgres-init.js after the
// copy and from server startup (and worker startup) whenever DATABASE_URL is
// set. Every step is safe to repeat and never prints row contents.
import { encryptSecret, isEncrypted } from './secrets.js';
import { slugify } from './slug.js';

/**
 * @param {{ query: (sql: string, params?: unknown[]) => Promise<any> }} client
 *   A connected pg Client or Pool.
 * @param {{ warn?: (message: string) => void }} [options]
 */
export async function normalizeLegacyData(client, { warn = () => {} } = {}) {
  // 1. Encrypt plaintext tenant secrets left over from older versions.
  try {
    const { rows } = await client.query(
      `select id, wa_token, app_secret_enc, webhook_verify_token from businesses
       where (wa_token is not null and wa_token <> '' and wa_token not like 'enc:v1:%')
          or (app_secret_enc is not null and app_secret_enc <> '' and app_secret_enc not like 'enc:v1:%')
          or (webhook_verify_token is not null and webhook_verify_token <> '' and webhook_verify_token not like 'enc:v1:%')`,
    );
    for (const row of rows) {
      const waToken = row.wa_token && !isEncrypted(row.wa_token) ? encryptSecret(row.wa_token) : row.wa_token;
      const appSecret =
        row.app_secret_enc && !isEncrypted(row.app_secret_enc) ? encryptSecret(row.app_secret_enc) : row.app_secret_enc;
      const verifyToken =
        row.webhook_verify_token && !isEncrypted(row.webhook_verify_token)
          ? encryptSecret(row.webhook_verify_token)
          : row.webhook_verify_token;
      await client.query('update businesses set wa_token=$1, app_secret_enc=$2, webhook_verify_token=$3 where id=$4', [
        waToken,
        appSecret,
        verifyToken,
        row.id,
      ]);
    }
  } catch (err) {
    // Same contract as SQLite: production refuses to boot without a valid key
    // in config validation; local dev falls back to plaintext until configured.
    warn(`[secrets] could not encrypt existing tenant secrets: ${err.message}`);
  }

  // 2. Carry over the old boolean reminder flag so already-reminded bookings
  // are never reminded again.
  await client.query('update bookings set reminded_at = start_ts where reminded = 1 and reminded_at is null');

  // 3. Backfill public slugs and timestamps for pre-multi-tenancy rows.
  const now = Date.now();
  const { rows } = await client.query("select id, name from businesses where slug is null or slug='' order by id");
  for (const row of rows) {
    const root = slugify(row.name);
    let slug = root;
    for (let i = 2; i < 500; i += 1) {
      const taken = await client.query('select 1 from businesses where slug=$1 and id<>$2 limit 1', [slug, row.id]);
      if (!taken.rows.length) break;
      slug = `${root}-${i}`;
    }
    await client.query('update businesses set slug=$1, created_at=coalesce(created_at, $2) where id=$3', [
      slug,
      now,
      row.id,
    ]);
  }
  await client.query('update businesses set created_at=$1 where created_at is null', [now]);
  await client.query('update businesses set trial_ends_at=$1 where trial_ends_at is null', [now + 14 * 24 * 3600 * 1000]);
}
