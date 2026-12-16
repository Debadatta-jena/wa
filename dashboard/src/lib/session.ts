/**
 * Session token helpers that work in both the Edge middleware runtime and
 * Node server actions. The token is `<expiryEpochMs>.<hmac-sha256-base64url>`.
 * The admin API key itself is never stored in the cookie.
 */

export const SESSION_COOKIE = "sid";
export const SESSION_TTL_SECONDS = 12 * 60 * 60;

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

async function hmacKey(): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(sessionSecret()),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

/** Create a signed session token valid for `ttlSeconds`. */
export async function signSession(ttlSeconds: number = SESSION_TTL_SECONDS): Promise<string> {
  const expiresAt = Date.now() + ttlSeconds * 1000;
  const payload = String(expiresAt);
  const signature = await crypto.subtle.sign("HMAC", await hmacKey(), new TextEncoder().encode(payload));
  return `${payload}.${bytesToBase64Url(new Uint8Array(signature))}`;
}

/** Verify signature and expiry. Returns false for anything malformed. */
export async function verifySession(token: string | undefined | null): Promise<boolean> {
  if (!token) return false;
  const [payload, signature, ...rest] = token.split(".");
  if (!payload || !signature || rest.length) return false;

  const expiresAt = Number(payload);
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) return false;

  try {
    const signatureBytes = base64UrlToBytes(signature);
    return await crypto.subtle.verify(
      "HMAC",
      await hmacKey(),
      signatureBytes,
      new TextEncoder().encode(payload),
    );
  } catch {
    return false;
  }
}
