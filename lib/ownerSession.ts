// Owner login session: a signed cookie that cannot be forged, valid for 12
// hours, or for 180 days on a remembered device (renewed while it is used).
//
// Token: v1.<remember 1|0>.<issued ms>.<HMAC-SHA256 signature>
// Signed with SESSION_SECRET, or else the server-only Supabase service key
// plus the owner PIN, so changing the PIN logs every device out.
// Web Crypto only, so it works in proxy.ts as well as in server code.

export const OWNER_COOKIE = 'owner_session';

const HOUR = 3600_000;
const DAY = 24 * HOUR;
/** How long a login lasts. */
export const SESSION_MS = { remember: 180 * DAY, once: 12 * HOUR };
/** A remembered session is renewed when it is older than this. */
const RENEW_AFTER_MS = DAY;

function secret(): string {
  const s = process.env.SESSION_SECRET || `${process.env.SUPABASE_SERVICE_ROLE_KEY ?? ''}|${process.env.OWNER_PIN ?? ''}`;
  if (s.length < 16) throw new Error('No session secret configured');
  return s;
}

const b64url = (buf: ArrayBuffer) =>
  btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

async function sign(data: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(secret()), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'],
  );
  return b64url(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(data)));
}

/** A fresh session token. */
export async function createOwnerToken(remember: boolean, issued = Date.now()): Promise<string> {
  const body = `v1.${remember ? 1 : 0}.${issued}`;
  return `${body}.${await sign(body)}`;
}

export interface OwnerSession { remember: boolean; issued: number }

/** The session in a cookie value, or null when it is missing, forged or expired. */
export async function readOwnerToken(value: string | undefined | null): Promise<OwnerSession | null> {
  if (!value) return null;
  const m = value.match(/^(v1\.([01])\.(\d+))\.([A-Za-z0-9_-]+)$/);
  if (!m) return null;
  let expected: string;
  try { expected = await sign(m[1]); } catch { return null; }
  // Constant-time compare.
  if (expected.length !== m[4].length) return null;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ m[4].charCodeAt(i);
  if (diff !== 0) return null;
  const remember = m[2] === '1';
  const issued = Number(m[3]);
  const age = Date.now() - issued;
  if (age < 0 || age > (remember ? SESSION_MS.remember : SESSION_MS.once)) return null;
  return { remember, issued };
}

/** A remembered session old enough to be renewed (sliding expiry). */
export const shouldRenew = (s: OwnerSession) => s.remember && Date.now() - s.issued > RENEW_AFTER_MS;

/** Cookie options for a token. */
export function ownerCookieOptions(remember: boolean) {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax' as const,
    path: '/',
    maxAge: Math.floor((remember ? SESSION_MS.remember : SESSION_MS.once) / 1000),
  };
}
