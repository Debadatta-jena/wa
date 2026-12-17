// Outbound email for invitations, password resets and notifications.
//
// Two delivery mechanisms are supported (zero new npm dependencies):
//   1. Resend HTTP API: set RESEND_API_KEY and MAIL_FROM (recommended in production).
//   2. A custom command: MAIL_CMD="node scripts/send-mail.js --to {to} --subject {subject} --text {text}"
//      The template is split into argv and executed WITHOUT a shell; {to},
//      {subject} and {text} are replaced per argument.
// Without either, links are returned by the API in development only.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const DEFAULT_RESEND_URL = 'https://api.resend.com/emails';

export function mailProvider(env = process.env) {
  if (env.RESEND_API_KEY?.trim()) return 'resend';
  if (env.MAIL_CMD?.trim()) return 'cmd';
  return null;
}

export function mailConfigured(env = process.env) {
  return Boolean(mailProvider(env));
}

export function splitArgv(template) {
  return (String(template).match(/"[^"]*"|\S+/g) || []).map((part) => part.replace(/^"|"$/g, ''));
}

async function sendViaResend({ to, subject, text, timeoutMs, env }) {
  const apiUrl = env.RESEND_API_URL?.trim() || DEFAULT_RESEND_URL;
  const from = env.MAIL_FROM?.trim() || 'onboarding@resend.dev';
  try {
    const res = await fetch(apiUrl, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${env.RESEND_API_KEY.trim()}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ from, to: [to], subject, text }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const raw = await res.text().catch(() => '');
    let data = null;
    try {
      data = raw ? JSON.parse(raw) : null;
    } catch {
      data = null;
    }
    if (!res.ok) {
      return { ok: false, reason: data?.message || data?.error?.message || `email API returned ${res.status}` };
    }
    return { ok: true, id: data?.id ?? null, provider: 'resend' };
  } catch (err) {
    return { ok: false, reason: err?.name === 'TimeoutError' ? 'email API timed out' : err?.message || 'email API request failed' };
  }
}

async function sendViaCommand({ to, subject, text, timeoutMs, template }) {
  const argv = splitArgv(template).map((arg) =>
    arg.replaceAll('{to}', to).replaceAll('{subject}', subject).replaceAll('{text}', text),
  );
  if (!argv.length) return { ok: false, reason: 'MAIL_CMD is empty' };
  try {
    await execFileAsync(argv[0], argv.slice(1), { timeout: timeoutMs, windowsHide: true });
    return { ok: true, provider: 'cmd' };
  } catch (err) {
    return { ok: false, reason: err?.message || 'mail command failed' };
  }
}

export async function sendMail({ to, subject, text, timeoutMs = 15000, env = process.env }) {
  const provider = mailProvider(env);
  if (provider === 'resend') return sendViaResend({ to, subject, text, timeoutMs, env });
  if (provider === 'cmd') return sendViaCommand({ to, subject, text, timeoutMs, template: env.MAIL_CMD.trim() });
  return { ok: false, reason: 'no email provider configured (set RESEND_API_KEY + MAIL_FROM or MAIL_CMD)' };
}
