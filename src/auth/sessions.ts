/**
 * Server-side sessions. The browser holds 32 random bytes in an HttpOnly cookie; the database keeps
 * only their SHA-256, so a copied database cannot be used to sign in.
 */
import { createHash, randomBytes } from 'node:crypto';
import type { Store } from '../db/store.js';
import { toAuthUser } from './users.js';
import type { AuthUser } from './types.js';

type Row = Record<string, unknown>;

export const SESSION_COOKIE = 'ea_session';
export const PRE_COOKIE = 'ea_pre';
export const SESSION_DAYS = 30;
const SESSION_MS = SESSION_DAYS * 86_400_000;
/** last_seen_at is written at most this often, so reading pages does not write on every request. */
const TOUCH_MS = 5 * 60_000;

export function sessionHash(raw: string): string {
  return createHash('sha256').update(raw).digest('hex');
}

/** Starts a session (a new id at every sign-in). Returns the cookie value. */
export function createSession(store: Store, userId: number, userAgent: string | null, now: Date = new Date()): string {
  const raw = randomBytes(32).toString('base64url');
  const at = now.toISOString();
  store.db
    .prepare('INSERT INTO sessions (id_hash, user_id, created_at, last_seen_at, expires_at, user_agent) VALUES (?, ?, ?, ?, ?, ?)')
    .run(sessionHash(raw), userId, at, at, new Date(now.getTime() + SESSION_MS).toISOString(), userAgent?.slice(0, 200) ?? null);
  return raw;
}

export interface ActiveSession {
  user: AuthUser;
  idHash: string;
  /** The expiry moved forward on this request: send the cookie again so the browser keeps it too. */
  renewed: boolean;
}

/** The session's user, or null (unknown, expired or a deactivated user). Sliding expiry. */
export function readSession(store: Store, raw: string, now: Date = new Date()): ActiveSession | null {
  if (!/^[A-Za-z0-9_-]{40,60}$/.test(raw)) return null;
  const idHash = sessionHash(raw);
  const row = store.db
    .prepare(
      `SELECT s.expires_at, s.last_seen_at, u.* FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.id_hash = ?`,
    )
    .get(idHash) as Row | undefined;
  if (!row) return null;
  if (Date.parse(String(row.expires_at)) <= now.getTime() || Number(row.active) !== 1) {
    store.db.prepare('DELETE FROM sessions WHERE id_hash = ?').run(idHash);
    return null;
  }
  const renewed = now.getTime() - Date.parse(String(row.last_seen_at)) >= TOUCH_MS;
  if (renewed) {
    store.db
      .prepare('UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE id_hash = ?')
      .run(now.toISOString(), new Date(now.getTime() + SESSION_MS).toISOString(), idHash);
  }
  return { user: toAuthUser(row), idHash, renewed };
}

export function deleteSession(store: Store, idHash: string): void {
  store.db.prepare('DELETE FROM sessions WHERE id_hash = ?').run(idHash);
}

/** Ends every session of a user, except the one given (the person changing their password). */
export function deleteUserSessions(store: Store, userId: number, exceptHash: string | null = null): number {
  return store.db.prepare('DELETE FROM sessions WHERE user_id = ? AND id_hash IS NOT ?').run(userId, exceptHash).changes;
}

export function pruneSessions(store: Store, now: Date = new Date()): void {
  store.db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now.toISOString());
}

// ---------------------------------------------------------------------------
// Cookies (Fastify's cookie plugin is not needed for two cookies)
// ---------------------------------------------------------------------------

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    const name = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (name && !(name in out)) {
      try {
        out[name] = decodeURIComponent(value);
      } catch {
        out[name] = value;
      }
    }
  }
  return out;
}

export interface CookieOptions {
  maxAgeSeconds: number | null;
  secure: boolean;
}

/** HttpOnly, SameSite=Lax, Path=/; Secure on https. A null max age makes a browser-session cookie. */
export function serializeCookie(name: string, value: string, opts: CookieOptions): string {
  const parts = [`${name}=${encodeURIComponent(value)}`, 'Path=/', 'HttpOnly', 'SameSite=Lax'];
  if (opts.maxAgeSeconds !== null) parts.push(`Max-Age=${opts.maxAgeSeconds}`);
  if (opts.secure) parts.push('Secure');
  return parts.join('; ');
}
