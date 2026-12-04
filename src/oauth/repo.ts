/**
 * Storage for "Connect to Claude": registered clients, pending sign-in requests, grants (one per
 * person who pressed Allow), single-use codes and tokens. Codes and tokens are random 32-byte
 * values; only their SHA-256 is stored, so a copy of the database cannot be used to act as anyone.
 */
import { randomBytes } from 'node:crypto';
import type { Store } from '../db/store.js';
import { sha256Hex } from '../util/crypto.js';

export type ClientAuthMethod = 'none' | 'client_secret_post' | 'client_secret_basic';

export interface OAuthClient {
  id: string;
  secretHash: string | null;
  authMethod: ClientAuthMethod;
  name: string;
  uri: string | null;
  redirectUris: string[];
  createdAt: string;
  lastUsedAt: string | null;
}

export interface OAuthRequestRow {
  id: string;
  clientId: string;
  redirectUri: string;
  state: string | null;
  codeChallenge: string;
  scope: string;
  resource: string | null;
  createdAt: string;
  expiresAt: string;
}

export interface OAuthGrant {
  id: number;
  clientId: string;
  userId: number;
  scope: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

export interface OAuthCodeRow {
  codeHash: string;
  grantId: number;
  redirectUri: string;
  codeChallenge: string;
  resource: string | null;
  expiresAt: string;
  usedAt: string | null;
}

export interface OAuthTokenRow {
  tokenHash: string;
  grantId: number;
  kind: 'access' | 'refresh';
  expiresAt: string;
  usedAt: string | null;
  createdAt: string;
}

type Row = Record<string, unknown>;

/** 32 random bytes, base64url: codes, tokens, client ids and secrets. */
export function randomToken(): string {
  return randomBytes(32).toString('base64url');
}

export function hashToken(value: string): string {
  return sha256Hex(value);
}

const str = (v: unknown): string => String(v ?? '');
const strOrNull = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));

// ---------------------------------------------------------------------------
// Clients
// ---------------------------------------------------------------------------

function toClient(r: Row): OAuthClient {
  return {
    id: str(r.id),
    secretHash: strOrNull(r.secret_hash),
    authMethod: str(r.auth_method) as ClientAuthMethod,
    name: str(r.name),
    uri: strOrNull(r.uri),
    redirectUris: parseList(r.redirect_uris),
    createdAt: str(r.created_at),
    lastUsedAt: strOrNull(r.last_used_at),
  };
}

function parseList(value: unknown): string[] {
  try {
    const list: unknown = JSON.parse(str(value));
    return Array.isArray(list) ? list.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

export function insertClient(store: Store, c: Omit<OAuthClient, 'lastUsedAt'>): void {
  store.db
    .prepare('INSERT INTO oauth_clients (id, secret_hash, auth_method, name, uri, redirect_uris, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(c.id, c.secretHash, c.authMethod, c.name, c.uri, JSON.stringify(c.redirectUris), c.createdAt);
}

export function getClient(store: Store, id: string): OAuthClient | null {
  const row = store.db.prepare('SELECT * FROM oauth_clients WHERE id = ?').get(id) as Row | undefined;
  return row ? toClient(row) : null;
}

export function countClients(store: Store): number {
  return Number((store.db.prepare('SELECT COUNT(*) AS n FROM oauth_clients').get() as Row).n);
}

/**
 * Makes room for new registrations: removes the oldest clients with no standing grant (never
 * allowed, or removed in Settings). Their old grants, codes and tokens go with them.
 */
export function pruneUnusedClients(store: Store, keep: number): void {
  const excess = countClients(store) - keep;
  if (excess <= 0) return;
  store.db
    .prepare(
      `DELETE FROM oauth_clients WHERE id IN (
         SELECT c.id FROM oauth_clients c
         WHERE NOT EXISTS (SELECT 1 FROM oauth_grants g WHERE g.client_id = c.id AND g.revoked_at IS NULL)
         ORDER BY COALESCE(c.last_used_at, c.created_at) LIMIT ?)`,
    )
    .run(excess);
}

// ---------------------------------------------------------------------------
// Authorization requests (between /oauth/authorize and the Allow button)
// ---------------------------------------------------------------------------

export function insertRequest(store: Store, r: OAuthRequestRow): void {
  store.db
    .prepare(
      'INSERT INTO oauth_requests (id, client_id, redirect_uri, state, code_challenge, scope, resource, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    )
    .run(r.id, r.clientId, r.redirectUri, r.state, r.codeChallenge, r.scope, r.resource, r.createdAt, r.expiresAt);
}

export function getRequest(store: Store, id: string): OAuthRequestRow | null {
  const r = store.db.prepare('SELECT * FROM oauth_requests WHERE id = ?').get(id) as Row | undefined;
  if (!r) return null;
  return {
    id: str(r.id),
    clientId: str(r.client_id),
    redirectUri: str(r.redirect_uri),
    state: strOrNull(r.state),
    codeChallenge: str(r.code_challenge),
    scope: str(r.scope),
    resource: strOrNull(r.resource),
    createdAt: str(r.created_at),
    expiresAt: str(r.expires_at),
  };
}

export function deleteRequest(store: Store, id: string): void {
  store.db.prepare('DELETE FROM oauth_requests WHERE id = ?').run(id);
}

export function pruneExpired(store: Store, now: Date): void {
  const iso = now.toISOString();
  store.db.prepare('DELETE FROM oauth_requests WHERE expires_at < ?').run(iso);
  // Used codes are kept until they expire so a replay can still be recognised (and punished).
  store.db.prepare('DELETE FROM oauth_codes WHERE expires_at < ?').run(iso);
  store.db.prepare('DELETE FROM oauth_tokens WHERE expires_at < ?').run(iso);
}

// ---------------------------------------------------------------------------
// Grants
// ---------------------------------------------------------------------------

function toGrant(r: Row): OAuthGrant {
  return {
    id: Number(r.id),
    clientId: str(r.client_id),
    userId: Number(r.user_id),
    scope: str(r.scope),
    createdAt: str(r.created_at),
    lastUsedAt: strOrNull(r.last_used_at),
    revokedAt: strOrNull(r.revoked_at),
  };
}

export function insertGrant(store: Store, clientId: string, userId: number, scope: string, now: Date): number {
  const result = store.db
    .prepare('INSERT INTO oauth_grants (client_id, user_id, scope, created_at) VALUES (?, ?, ?, ?)')
    .run(clientId, userId, scope, now.toISOString());
  return Number(result.lastInsertRowid);
}

export function getGrant(store: Store, id: number): OAuthGrant | null {
  const r = store.db.prepare('SELECT * FROM oauth_grants WHERE id = ?').get(id) as Row | undefined;
  return r ? toGrant(r) : null;
}

/** Revokes a grant and deletes its codes and tokens. True when it was active. */
export function revokeGrant(store: Store, id: number, now: Date): boolean {
  return store.db.transaction(() => {
    const changed = store.db.prepare('UPDATE oauth_grants SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').run(now.toISOString(), id).changes;
    store.db.prepare('DELETE FROM oauth_tokens WHERE grant_id = ?').run(id);
    store.db.prepare('DELETE FROM oauth_codes WHERE grant_id = ?').run(id);
    return changed > 0;
  })();
}

/** Writes last_used_at at most once a minute, so busy clients do not write on every call. */
export function touchGrant(store: Store, grant: Pick<OAuthGrant, 'id' | 'clientId' | 'lastUsedAt'>, now: Date): void {
  if (grant.lastUsedAt && now.getTime() - Date.parse(grant.lastUsedAt) < 60_000) return;
  const iso = now.toISOString();
  store.db.prepare('UPDATE oauth_grants SET last_used_at = ? WHERE id = ?').run(iso, grant.id);
  store.db.prepare('UPDATE oauth_clients SET last_used_at = ? WHERE id = ?').run(iso, grant.clientId);
}

export interface GrantListRow {
  grant: OAuthGrant;
  clientName: string;
  clientUri: string | null;
  userName: string;
}

/** Active grants, newest use first. */
export function listActiveGrants(store: Store): GrantListRow[] {
  const rows = store.db
    .prepare(
      `SELECT g.*, c.name AS client_name, c.uri AS client_uri, u.name AS user_name
         FROM oauth_grants g JOIN oauth_clients c ON c.id = g.client_id JOIN users u ON u.id = g.user_id
        WHERE g.revoked_at IS NULL
        ORDER BY COALESCE(g.last_used_at, g.created_at) DESC, g.id DESC`,
    )
    .all() as Row[];
  return rows.map((r) => ({ grant: toGrant(r), clientName: str(r.client_name), clientUri: strOrNull(r.client_uri), userName: str(r.user_name) }));
}

/** The newest use of any grant, revoked or not, for "Claude last connected 5 minutes ago". */
export function lastConnection(store: Store): { at: string; clientName: string } | null {
  const r = store.db
    .prepare(
      `SELECT COALESCE(g.last_used_at, g.created_at) AS at, c.name AS client_name
         FROM oauth_grants g JOIN oauth_clients c ON c.id = g.client_id
        ORDER BY COALESCE(g.last_used_at, g.created_at) DESC LIMIT 1`,
    )
    .get() as Row | undefined;
  return r ? { at: str(r.at), clientName: str(r.client_name) } : null;
}

// ---------------------------------------------------------------------------
// Codes and tokens
// ---------------------------------------------------------------------------

export function insertCode(store: Store, c: Omit<OAuthCodeRow, 'usedAt'>): void {
  store.db
    .prepare('INSERT INTO oauth_codes (code_hash, grant_id, redirect_uri, code_challenge, resource, expires_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(c.codeHash, c.grantId, c.redirectUri, c.codeChallenge, c.resource, c.expiresAt);
}

export function getCode(store: Store, codeHash: string): OAuthCodeRow | null {
  const r = store.db.prepare('SELECT * FROM oauth_codes WHERE code_hash = ?').get(codeHash) as Row | undefined;
  if (!r) return null;
  return {
    codeHash: str(r.code_hash),
    grantId: Number(r.grant_id),
    redirectUri: str(r.redirect_uri),
    codeChallenge: str(r.code_challenge),
    resource: strOrNull(r.resource),
    expiresAt: str(r.expires_at),
    usedAt: strOrNull(r.used_at),
  };
}

/** Marks a code used. False when it was already used (the caller then revokes the grant). */
export function useCode(store: Store, codeHash: string, now: Date): boolean {
  return store.db.prepare('UPDATE oauth_codes SET used_at = ? WHERE code_hash = ? AND used_at IS NULL').run(now.toISOString(), codeHash).changes > 0;
}

export function insertToken(store: Store, t: Omit<OAuthTokenRow, 'usedAt'>): void {
  store.db
    .prepare('INSERT INTO oauth_tokens (token_hash, grant_id, kind, expires_at, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(t.tokenHash, t.grantId, t.kind, t.expiresAt, t.createdAt);
}

export function getToken(store: Store, tokenHash: string): OAuthTokenRow | null {
  const r = store.db.prepare('SELECT * FROM oauth_tokens WHERE token_hash = ?').get(tokenHash) as Row | undefined;
  if (!r) return null;
  return {
    tokenHash: str(r.token_hash),
    grantId: Number(r.grant_id),
    kind: str(r.kind) as 'access' | 'refresh',
    expiresAt: str(r.expires_at),
    usedAt: strOrNull(r.used_at),
    createdAt: str(r.created_at),
  };
}

/** Marks a refresh token used. False when it was already used: a sign of a stolen token. */
export function useToken(store: Store, tokenHash: string, now: Date): boolean {
  return store.db.prepare('UPDATE oauth_tokens SET used_at = ? WHERE token_hash = ? AND used_at IS NULL').run(now.toISOString(), tokenHash).changes > 0;
}

export function deleteToken(store: Store, tokenHash: string): void {
  store.db.prepare('DELETE FROM oauth_tokens WHERE token_hash = ?').run(tokenHash);
}
