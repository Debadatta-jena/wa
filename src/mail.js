// Optional outbound email for invitations and password resets.
//
// No SMTP client is bundled (zero new dependencies). Deployments provide a
// command, for example:
//   MAIL_CMD="node scripts/send-mail.js --to {to} --subject {subject} --text {text}"
// The template is split into argv and executed WITHOUT a shell; {to}, {subject}
// and {text} are replaced per argument. Without MAIL_CMD the links are returned
// by the API instead (development) or logged as a warning (production).
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export function mailConfigured() {
  return Boolean(process.env.MAIL_CMD?.trim());
}

export function splitArgv(template) {
  return (String(template).match(/"[^"]*"|\S+/g) || []).map((part) => part.replace(/^"|"$/g, ''));
}

export async function sendMail({ to, subject, text, timeoutMs = 15000 }) {
  const template = process.env.MAIL_CMD?.trim();
  if (!template) return { ok: false, reason: 'MAIL_CMD is not configured' };
  const argv = splitArgv(template).map((arg) =>
    arg.replaceAll('{to}', to).replaceAll('{subject}', subject).replaceAll('{text}', text),
  );
  if (!argv.length) return { ok: false, reason: 'MAIL_CMD is empty' };
  try {
    await execFileAsync(argv[0], argv.slice(1), { timeout: timeoutMs, windowsHide: true });
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: err?.message || 'mail command failed' };
  }
}
