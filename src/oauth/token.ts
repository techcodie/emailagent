/**
 * The token endpoint (RFC 6749 with PKCE, RFC 7636) and revocation (RFC 7009).
 *
 * - A code works once, within 60 seconds, with the verifier whose S256 hash was sent at the start.
 *   A second use of a code means someone copied it: the whole grant is revoked.
 * - Refresh tokens rotate: each use returns a new pair and retires the old one. A retired refresh
 *   token coming back means it leaked: again the whole grant is revoked.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import type { Store } from '../db/store.js';
import { getUserRow } from '../auth/users.js';
import type { Config } from '../config.js';
import { scopeAccepted } from './authorize.js';
import { ACCESS_TOKEN_SECONDS, mcpResource, OAuthError, OAUTH_SCOPE, REFRESH_TOKEN_DAYS } from './metadata.js';
import {
  deleteToken,
  getClient,
  getCode,
  getGrant,
  getToken,
  hashToken,
  insertToken,
  randomToken,
  revokeGrant,
  touchGrant,
  useCode,
  useToken,
  type OAuthClient,
  type OAuthGrant,
} from './repo.js';

const VERIFIER_RE = /^[A-Za-z0-9._~-]{43,128}$/;

export interface TokenPair {
  access_token: string;
  token_type: 'Bearer';
  expires_in: number;
  refresh_token: string;
  scope: string;
}

/** What the revoke and token endpoints need to know about who is calling. */
export interface TokenCall {
  params: Record<string, string>;
  /** The Authorization header, for client_secret_basic. */
  authorization: string | undefined;
}

/** Form-encoded (the standard) or JSON bodies, as one flat map of strings. */
export function readTokenParams(body: unknown, contentType: string | undefined): Record<string, string> {
  if (!Buffer.isBuffer(body) || body.length === 0) return {};
  const text = body.toString('utf8');
  const type = (contentType ?? '').split(';')[0]?.trim().toLowerCase();
  if (type === 'application/json') {
    try {
      const value: unknown = JSON.parse(text);
      if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
      return Object.fromEntries(Object.entries(value).filter((e): e is [string, string] => typeof e[1] === 'string'));
    } catch {
      throw new OAuthError('invalid_request', 'The body could not be read.');
    }
  }
  const out: Record<string, string> = {};
  for (const [k, v] of new URLSearchParams(text)) {
    // A parameter sent twice is refused (RFC 6749 section 3.2).
    if (k in out) throw new OAuthError('invalid_request', `${k} was sent more than once.`);
    out[k] = v;
  }
  return out;
}

function sameSecret(given: string, storedHash: string): boolean {
  const a = Buffer.from(hashToken(given), 'hex');
  const b = Buffer.from(storedHash, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

function basicCredentials(header: string | undefined): { id: string; secret: string } | null {
  if (!header || !/^basic /i.test(header)) return null;
  const decoded = Buffer.from(header.slice(6).trim(), 'base64').toString('utf8');
  const colon = decoded.indexOf(':');
  if (colon < 0) return null;
  try {
    return { id: decodeURIComponent(decoded.slice(0, colon)), secret: decodeURIComponent(decoded.slice(colon + 1)) };
  } catch {
    return null;
  }
}

/** Client authentication by the method the client registered with. */
export function authenticateClient(store: Store, call: TokenCall): OAuthClient {
  const basic = basicCredentials(call.authorization);
  const id = basic?.id ?? call.params.client_id ?? '';
  const client = id ? getClient(store, id) : null;
  const fail = (): never => {
    throw new OAuthError('invalid_client', 'The app could not be identified.', 401);
  };
  if (!client) return fail();
  if (basic && call.params.client_id && call.params.client_id !== basic.id) return fail();
  switch (client.authMethod) {
    case 'none':
      if (basic || call.params.client_secret) return fail();
      return client;
    case 'client_secret_basic':
      if (!basic || !client.secretHash || !sameSecret(basic.secret, client.secretHash)) return fail();
      return client;
    case 'client_secret_post': {
      const secret = call.params.client_secret;
      if (basic || !secret || !client.secretHash || !sameSecret(secret, client.secretHash)) return fail();
      return client;
    }
  }
}

function s256(verifier: string): string {
  return createHash('sha256').update(verifier).digest('base64url');
}

function sameText(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function invalidGrant(description: string): OAuthError {
  return new OAuthError('invalid_grant', description);
}

/** The grant behind a code or refresh token, if it still stands and its person is still active. */
function standingGrant(store: Store, grantId: number, client: OAuthClient): OAuthGrant {
  const grant = getGrant(store, grantId);
  if (!grant || grant.revokedAt || grant.clientId !== client.id) throw invalidGrant('This sign-in is no longer valid. Connect again.');
  const user = getUserRow(store, grant.userId);
  if (!user || Number(user.active) !== 1) throw invalidGrant('The person who allowed this app can no longer sign in.');
  return grant;
}

function issuePair(store: Store, grant: OAuthGrant, now: Date): TokenPair {
  const access = randomToken();
  const refresh = randomToken();
  const createdAt = now.toISOString();
  insertToken(store, { tokenHash: hashToken(access), grantId: grant.id, kind: 'access', expiresAt: new Date(now.getTime() + ACCESS_TOKEN_SECONDS * 1000).toISOString(), createdAt });
  insertToken(store, {
    tokenHash: hashToken(refresh),
    grantId: grant.id,
    kind: 'refresh',
    expiresAt: new Date(now.getTime() + REFRESH_TOKEN_DAYS * 86_400_000).toISOString(),
    createdAt,
  });
  touchGrant(store, grant, now);
  return { access_token: access, token_type: 'Bearer', expires_in: ACCESS_TOKEN_SECONDS, refresh_token: refresh, scope: OAUTH_SCOPE };
}

function exchangeCode(store: Store, cfg: Config, client: OAuthClient, params: Record<string, string>, now: Date): TokenPair {
  const code = params.code;
  if (!code) throw new OAuthError('invalid_request', 'code is required.');
  const row = getCode(store, hashToken(code));
  if (!row) throw invalidGrant('The code is not valid.');
  if (row.usedAt) {
    // A replayed code: whoever holds the first tokens may not be who we think.
    revokeGrant(store, row.grantId, now);
    throw invalidGrant('The code was already used.');
  }
  if (Date.parse(row.expiresAt) <= now.getTime()) throw invalidGrant('The code has expired.');
  const grant = standingGrant(store, row.grantId, client);
  if (params.redirect_uri !== row.redirectUri) throw invalidGrant('redirect_uri does not match.');
  const verifier = params.code_verifier ?? '';
  if (!VERIFIER_RE.test(verifier) || !sameText(s256(verifier), row.codeChallenge)) throw invalidGrant('The PKCE code_verifier does not match.');
  if (params.resource !== undefined && params.resource !== (row.resource ?? mcpResource(cfg))) throw new OAuthError('invalid_target', 'resource does not match.');
  if (!useCode(store, row.codeHash, now)) {
    revokeGrant(store, row.grantId, now);
    throw invalidGrant('The code was already used.');
  }
  return issuePair(store, grant, now);
}

function refresh(store: Store, cfg: Config, client: OAuthClient, params: Record<string, string>, now: Date): TokenPair {
  const token = params.refresh_token;
  if (!token) throw new OAuthError('invalid_request', 'refresh_token is required.');
  if (params.scope !== undefined && !scopeAccepted(params.scope)) throw new OAuthError('invalid_scope', `The only scope is "${OAUTH_SCOPE}".`);
  if (params.resource !== undefined && params.resource !== mcpResource(cfg)) throw new OAuthError('invalid_target', 'resource does not match.');
  const row = getToken(store, hashToken(token));
  if (!row || row.kind !== 'refresh') throw invalidGrant('The refresh token is not valid.');
  const grant = getGrant(store, row.grantId);
  if (!grant || grant.clientId !== client.id) throw invalidGrant('The refresh token is not valid.');
  if (row.usedAt) {
    revokeGrant(store, row.grantId, now);
    throw invalidGrant('The refresh token was already used.');
  }
  if (Date.parse(row.expiresAt) <= now.getTime()) throw invalidGrant('The refresh token has expired. Connect again.');
  const standing = standingGrant(store, row.grantId, client);
  if (!useToken(store, row.tokenHash, now)) {
    revokeGrant(store, row.grantId, now);
    throw invalidGrant('The refresh token was already used.');
  }
  return issuePair(store, standing, now);
}

/** POST /oauth/token. Throws OAuthError for every refusal. */
export function tokenRequest(store: Store, cfg: Config, call: TokenCall, now: Date): TokenPair {
  const grantType = call.params.grant_type;
  if (grantType !== 'authorization_code' && grantType !== 'refresh_token') {
    throw new OAuthError('unsupported_grant_type', 'Only authorization_code and refresh_token are supported.');
  }
  const client = authenticateClient(store, call);
  return grantType === 'authorization_code' ? exchangeCode(store, cfg, client, call.params, now) : refresh(store, cfg, client, call.params, now);
}

/**
 * POST /oauth/revoke. Always succeeds for the caller (RFC 7009), but only acts on the caller's own
 * tokens. Revoking a refresh token ends the whole grant; an access token just stops working.
 * Returns the revoked grant's id when a grant ended.
 */
export function revokeRequest(store: Store, call: TokenCall, now: Date): number | null {
  let client: OAuthClient;
  try {
    client = authenticateClient(store, call);
  } catch {
    return null;
  }
  const token = call.params.token;
  if (!token) return null;
  const row = getToken(store, hashToken(token));
  if (!row) return null;
  const grant = getGrant(store, row.grantId);
  if (!grant || grant.clientId !== client.id) return null;
  if (row.kind === 'access') {
    deleteToken(store, row.tokenHash);
    return null;
  }
  return revokeGrant(store, grant.id, now) ? grant.id : null;
}
