// Create (or update) an owner account for an existing business.
//
//   npm run owner -- --email owner@salon.com --password "a long password" [--business 1] [--name Priya]
//
// Needed once when upgrading a pre-SaaS deployment (the old dashboard used one
// shared admin key) and useful for support when an owner is locked out.
import db from '../src/db-async.js';
import { hashPassword, isValidEmail, normalizeEmail, passwordProblem } from '../src/auth.js';

function arg(name, fallback = null) {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

const email = normalizeEmail(arg('email'));
const password = arg('password');
const name = arg('name');
const businessArg = arg('business');

if (!isValidEmail(email)) {
  console.error('usage: npm run owner -- --email owner@example.com --password "at least 8 chars" [--business 1] [--name Priya]');
  process.exit(1);
}
const problem = passwordProblem(password);
if (problem) {
  console.error(problem);
  process.exit(1);
}

const business = businessArg
  ? await db.prepare('select * from businesses where id=?').get(Number(businessArg))
  : await db.prepare('select * from businesses order by id limit 1').get();
if (!business) {
  console.error('no business exists yet - create one (sign up in the dashboard) or run the seed first');
  process.exit(1);
}

const passwordHash = await hashPassword(password);
const now = Date.now();
let user = await db.prepare('select * from users where email=?').get(email);
if (user) {
  await db.prepare('update users set password_hash=?, disabled_at=null where id=?').run(passwordHash, user.id);
} else {
  const created = await db
    .prepare('insert into users(email, password_hash, name, created_at) values(?,?,?,?) returning id')
    .run(email, passwordHash, name || null, now);
  user = await db.prepare('select * from users where id=?').get(Number(created.lastInsertRowid));
}

await db
  .prepare(
    "insert into memberships(user_id, business_id, role, created_at) values(?,?, 'owner', ?) on conflict(user_id, business_id) do update set role='owner'",
  )
  .run(user.id, business.id, now);

await db.close?.();
console.log(`owner ready: ${email} -> business #${business.id} "${business.name}"`);
