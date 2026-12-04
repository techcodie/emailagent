/**
 * Checks the access token on each /mcp call. A token works only while its grant stands and the
 * person who pressed Allow is still an active member; the connector then acts with their role.
 */
import { getUserRow, toAuthUser } from '../auth/users.js';
import type { AuthUser } from '../auth/types.js';
import type { Store } from '../db/store.js';
import { getClient, getGrant, getToken, hashToken, touchGrant } from './repo.js';

export interface BearerAuth {
  token: string;
  user: AuthUser;
  grantId: number;
  clientId: string;
  clientName: string;
  /** Seconds since the epoch. */
  expiresAt: number;
}

export type BearerResult = { ok: true; auth: BearerAuth } | { ok: false; tokenSent: boolean };

const TOKEN_RE = /^[A-Za-z0-9_-]{20,200}$/;

export function verifyBearer(store: Store, header: string | undefined, now: Date): BearerResult {
  const match = /^Bearer\s+(\S+)\s*$/i.exec(header ?? '');
  if (!match?.[1]) return { ok: false, tokenSent: Boolean(header) };
  const token = match[1];
  if (!TOKEN_RE.test(token)) return { ok: false, tokenSent: true };
  const row = getToken(store, hashToken(token));
  if (!row || row.kind !== 'access' || Date.parse(row.expiresAt) <= now.getTime()) return { ok: false, tokenSent: true };
  const grant = getGrant(store, row.grantId);
  if (!grant || grant.revokedAt) return { ok: false, tokenSent: true };
  const userRow = getUserRow(store, grant.userId);
  if (!userRow || Number(userRow.active) !== 1) return { ok: false, tokenSent: true };
  const client = getClient(store, grant.clientId);
  if (!client) return { ok: false, tokenSent: true };
  touchGrant(store, grant, now);
  return {
    ok: true,
    auth: {
      token,
      user: toAuthUser(userRow),
      grantId: grant.id,
      clientId: client.id,
      clientName: client.name,
      expiresAt: Math.floor(Date.parse(row.expiresAt) / 1000),
    },
  };
}
