/**
 * CSRF tokens: an HMAC of the session (or, before sign-in, of the pre-session cookie), so the
 * server needs no token table. Another site can make the browser send our cookies, but it cannot
 * read the token, and every state-changing request must echo it in `X-CSRF-Token`.
 */
import { createHmac, hkdfSync, timingSafeEqual } from 'node:crypto';

const keys = new Map<string, Buffer>();

function csrfKey(tokenSecret: string): Buffer {
  let key = keys.get(tokenSecret);
  if (!key) {
    key = Buffer.from(hkdfSync('sha256', tokenSecret, 'emailagent csrf v1', 'csrf', 32));
    keys.set(tokenSecret, key);
  }
  return key;
}

/** `kind` 's' for a signed-in session (its id hash), 'p' for the pre-session cookie value. */
export function csrfToken(tokenSecret: string, kind: 's' | 'p', value: string): string {
  return createHmac('sha256', csrfKey(tokenSecret)).update(`${kind}:${value}`).digest('base64url');
}

export function csrfMatches(expected: string, given: string | undefined): boolean {
  if (typeof given !== 'string' || given.length === 0) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(given);
  return a.length === b.length && timingSafeEqual(a, b);
}
