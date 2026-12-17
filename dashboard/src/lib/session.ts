/**
 * Session cookie helpers that work in both the Edge middleware runtime and
 * Node server actions. The cookie carries the opaque API session token plus its
 * expiry, signed with HMAC-SHA256 using DASHBOARD_SECRET:
 *
 *   base64url(JSON { t: token, e: expiryEpochMs }) + "." + base64url(HMAC)
 *
 * The token itself is only a random string; the API stores its SHA-256 hash, so
 * a leaked database does not leak usable sessions. Passwords and API keys never
 * touch the cookie.
 */

export const SESSION_COOKIE = "sid";
/** Rotating refresh token for the tenant dashboard (separate httpOnly cookie). */
export const REFRESH_COOKIE = "rid";
/**
 * The platform operator console has its own cookie (scoped to /ops) so a
 * tenant dashboard session never grants operator access and signing out of one
 * does not sign out of the other.
 */
export const OPS_COOKIE = "ops_sid";
export const OPS_REFRESH_COOKIE = "ops_rid";
/** Mirrors the API session lifetime (7 days). */
export const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;

const DEV_FALLBACK_SECRET = "insecure-dev-only-dashboard-secret-change-me-0123456789";

let warnedAboutSecret = false;

export function sessionSecret(): string {
  const configured = process.env.DASHBOARD_SECRET?.trim();
  if (configured && configured.length >= 16) return configured;

  // A known fallback secret would let anyone forge a dashboard session.
  if (process.env.NODE_ENV === "production") {
    throw new Error(
      "DASHBOARD_SECRET is required in production and must be at least 16 characters.",
    );
  }

  if (!warnedAboutSecret) {
    warnedAboutSecret = true;
    console.warn(
      "[dashboard] DASHBOARD_SECRET is missing or shorter than 16 characters. " +
        "Falling back to an INSECURE development secret. Set DASHBOARD_SECRET before deploying.",
    );
  }
  return DEV_FALLBACK_SECRET;
}

export function hasStrongSecret(): boolean {
  const configured = process.env.DASHBOARD_SECRET?.trim();
  return Boolean(configured && configured.length >= 16);
}

export interface SessionPayload {
  /** Opaque API session token (sent as `Authorization: Bearer`). */
  token: string;
  expiresAt: number;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlToBytes(value: string): Uint8Array<ArrayBuffer> {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function encodeText(text: string): string {
  return bytesToBase64Url(new TextEncoder().encode(text));
}

function decodeText(value: string): string {
  return new TextDecoder().decode(base64UrlToBytes(value));
}

async function hmacKey(): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(sessionSecret()),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

async function sign(payload: string): Promise<string> {
  const signature = await crypto.subtle.sign("HMAC", await hmacKey(), new TextEncoder().encode(payload));
  return bytesToBase64Url(new Uint8Array(signature));
}

/** Create a signed cookie value for an API session token. */
export async function signSession(
  token: string,
  expiresAt: number = Date.now() + SESSION_TTL_SECONDS * 1000,
): Promise<string> {
  const payload = encodeText(JSON.stringify({ t: token, e: expiresAt }));
  return `${payload}.${await sign(payload)}`;
}

/** Verify signature and expiry. Returns null for anything malformed. */
export async function verifySession(value: string | undefined | null): Promise<SessionPayload | null> {
  if (!value) return null;
  const [payload, signature, ...rest] = value.split(".");
  if (!payload || !signature || rest.length) return null;

  try {
    const valid = await crypto.subtle.verify(
      "HMAC",
      await hmacKey(),
      base64UrlToBytes(signature),
      new TextEncoder().encode(payload),
    );
    if (!valid) return null;
    const parsed = JSON.parse(decodeText(payload)) as { t?: unknown; e?: unknown };
    const token = typeof parsed.t === "string" ? parsed.t : "";
    const expiresAt = Number(parsed.e);
    if (!token || !Number.isFinite(expiresAt) || expiresAt <= Date.now()) return null;
    return { token, expiresAt };
  } catch {
    return null;
  }
}
