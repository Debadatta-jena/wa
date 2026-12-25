// Operator recovery when a user loses both their authenticator and recovery codes.
//
//   npm run reset-2fa -- --email user@example.com
//
// Disables TOTP for that account, deletes pending challenges/recovery codes and
// revokes all sessions so the user can sign in with their password and re-enroll.
// Requires shell access to the server/database (never exposed over the API).
import db from '../src/db-async.js';
import { disableTotp } from '../src/mfa.js';
import { isValidEmail, normalizeEmail, revokeUserSessions } from '../src/auth.js';

function arg(name, fallback = null) {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

const email = normalizeEmail(arg('email'));
if (!isValidEmail(email)) {
  console.error('usage: npm run reset-2fa -- --email user@example.com');
  process.exit(1);
}

const user = await db.prepare('select id, email from users where email=?').get(email);
if (!user) {
  console.error(`no account found for ${email}`);
  process.exit(1);
}

const now = Date.now();
const tx = db.transaction(async () => {
  await disableTotp(db, user.id, { now });
  await db.prepare('delete from mfa_challenges where user_id=?').run(user.id);
  await revokeUserSessions(db, user.id);
});
await tx();
await db.close?.();

console.log(`2FA reset for ${user.email}: TOTP disabled, recovery codes removed, all sessions revoked.`);
