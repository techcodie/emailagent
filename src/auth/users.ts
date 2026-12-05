/** Team members: the owner, approvers and viewers who sign in to the app. */
import { createHash, randomBytes } from 'node:crypto';
import type { Role, UserView } from '../api/contract.js';
import type { Store } from '../db/store.js';
import { normalizeEmail } from '../util/crypto.js';
import { hashPassword, verifyPassword } from './passwords.js';
import type { AuthUser } from './types.js';

type Row = Record<string, unknown>;

export const INVITE_DAYS = 7;

/** A dummy hash, so an unknown email costs the same scrypt work as a wrong password. */
let dummyHash: Promise<string> | null = null;

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function toAuthUser(r: Row): AuthUser {
  return { id: Number(r.id), name: String(r.name), email: String(r.email), role: String(r.role) as Role };
}

export function toUserView(r: Row): UserView {
  return {
    id: Number(r.id),
    name: String(r.name),
    email: String(r.email),
    role: String(r.role) as Role,
    receivesApprovals: Number(r.receives_approvals) === 1,
    active: Number(r.active) === 1,
    invitePending: r.password_hash === null && r.invite_token_hash !== null,
    lastLoginAt: r.last_login_at === null ? null : String(r.last_login_at),
    createdAt: String(r.created_at),
  };
}

export function getUserRow(store: Store, id: number): Row | null {
  return (store.db.prepare('SELECT * FROM users WHERE id = ?').get(id) as Row | undefined) ?? null;
}

export function getUserByEmail(store: Store, email: string): Row | null {
  return (store.db.prepare('SELECT * FROM users WHERE email = ?').get(normalizeEmail(email)) as Row | undefined) ?? null;
}

export function listUsers(store: Store): UserView[] {
  return (store.db.prepare('SELECT * FROM users ORDER BY id').all() as Row[]).map(toUserView);
}

/** The first active owner, used by the stdio MCP server and the CLI. */
export function firstOwner(store: Store): AuthUser | null {
  const row = store.db.prepare("SELECT * FROM users WHERE role = 'owner' AND active = 1 ORDER BY id LIMIT 1").get() as Row | undefined;
  return row ? toAuthUser(row) : null;
}

export interface NewUser {
  name: string;
  email: string;
  role: Role;
  receivesApprovals: boolean;
  passwordHash: string | null;
}

/** Throws when the address is already a team member (the caller turns it into a 409). */
export function insertUser(store: Store, u: NewUser, now: Date = new Date()): Row {
  const at = now.toISOString();
  const result = store.db
    .prepare(
      `INSERT INTO users (email, name, role, password_hash, receives_approvals, active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
    )
    .run(normalizeEmail(u.email), u.name.trim(), u.role, u.passwordHash, u.receivesApprovals ? 1 : 0, at, at);
  return getUserRow(store, Number(result.lastInsertRowid)) as Row;
}

/** A new invite link token for a user (stored as a hash; the plain token is shown once). */
export function issueInvite(store: Store, userId: number, now: Date = new Date()): { token: string; expiresAt: string } {
  const token = randomBytes(32).toString('base64url');
  const expiresAt = new Date(now.getTime() + INVITE_DAYS * 86_400_000).toISOString();
  store.db
    .prepare('UPDATE users SET invite_token_hash = ?, invite_expires_at = ?, updated_at = ? WHERE id = ?')
    .run(hashToken(token), expiresAt, now.toISOString(), userId);
  return { token, expiresAt };
}

/** A reset link lasts one hour. */
export const RESET_MINUTES = 60;

/**
 * A one-hour, single-use password reset link token for an active person who already has a password,
 * or null for an unknown address, a switched-off member or an invite not yet accepted. It reuses the
 * invite columns, so the welcome page sets the new password and a new request replaces an old link.
 */
export function issuePasswordReset(store: Store, email: string, now: Date = new Date()): { row: Row; token: string } | null {
  const row = store.db.prepare('SELECT * FROM users WHERE email = ? AND active = 1').get(normalizeEmail(email)) as Row | undefined;
  if (!row || row.password_hash === null) return null;
  const token = randomBytes(32).toString('base64url');
  const expiresAt = new Date(now.getTime() + RESET_MINUTES * 60_000).toISOString();
  store.db
    .prepare('UPDATE users SET invite_token_hash = ?, invite_expires_at = ?, updated_at = ? WHERE id = ?')
    .run(hashToken(token), expiresAt, now.toISOString(), row.id);
  return { row, token };
}

/** The user an unexpired invite token belongs to, or null. */
export function findInvite(store: Store, token: string, now: Date = new Date()): Row | null {
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) return null;
  const row = store.db.prepare('SELECT * FROM users WHERE invite_token_hash = ? AND active = 1').get(hashToken(token)) as Row | undefined;
  if (!row || typeof row.invite_expires_at !== 'string' || Date.parse(row.invite_expires_at) <= now.getTime()) return null;
  return row;
}

/** Sets the password and uses up the invite token. */
export async function acceptInvite(store: Store, token: string, password: string, now: Date = new Date()): Promise<AuthUser | null> {
  const row = findInvite(store, token, now);
  if (!row) return null;
  const hash = await hashPassword(password);
  store.db
    .prepare('UPDATE users SET password_hash = ?, invite_token_hash = NULL, invite_expires_at = NULL, updated_at = ? WHERE id = ?')
    .run(hash, now.toISOString(), row.id);
  return toAuthUser(row);
}

export async function setPassword(store: Store, userId: number, password: string, now: Date = new Date()): Promise<void> {
  const hash = await hashPassword(password);
  store.db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?').run(hash, now.toISOString(), userId);
}

/**
 * The user for this email and password, or null. Inactive users and users without a password
 * (an invite not yet accepted) cannot sign in. Unknown emails take as long as wrong passwords.
 */
export async function authenticate(store: Store, email: string, password: string): Promise<AuthUser | null> {
  const row = getUserByEmail(store, email);
  if (!row || Number(row.active) !== 1 || typeof row.password_hash !== 'string') {
    dummyHash ??= hashPassword('not a real password');
    await verifyPassword(password, await dummyHash);
    return null;
  }
  return (await verifyPassword(password, row.password_hash)) ? toAuthUser(row) : null;
}

export async function checkPassword(store: Store, userId: number, password: string): Promise<boolean> {
  const row = getUserRow(store, userId);
  return row !== null && (await verifyPassword(password, typeof row.password_hash === 'string' ? row.password_hash : null));
}

export function recordLogin(store: Store, userId: number, now: Date = new Date()): void {
  store.db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(now.toISOString(), userId);
}

/**
 * Switches a team member on or off. Switching off signs them out everywhere and revokes the Claude
 * connections they allowed, so nothing keeps acting with their role.
 */
export function setUserActive(store: Store, userId: number, active: boolean, now: Date = new Date()): void {
  const at = now.toISOString();
  store.tx(() => {
    store.db.prepare('UPDATE users SET active = ?, updated_at = ? WHERE id = ?').run(active ? 1 : 0, at, userId);
    if (active) return;
    store.db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
    store.db.prepare('DELETE FROM oauth_tokens WHERE grant_id IN (SELECT id FROM oauth_grants WHERE user_id = ?)').run(userId);
    store.db.prepare('UPDATE oauth_grants SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL').run(at, userId);
  });
}
