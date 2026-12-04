/**
 * The authorization step. /oauth/authorize checks the request and parks it for ten minutes; the app
 * then shows the consent page (sign in first), and the person's Allow or Don't allow sends Claude
 * back with a single-use code or `access_denied`. Problems with the client or its return address
 * are shown as a page and never redirected, so this server is never an open redirector.
 */
import type { OAuthConsentView } from '../api/contract.js';
import type { AuthUser } from '../auth/types.js';
import type { Config } from '../config.js';
import type { Store } from '../db/store.js';
import { CODE_SECONDS, mcpResource, oauthIssuer, OAUTH_SCOPE, REQUEST_MINUTES } from './metadata.js';
import { deleteRequest, getClient, getRequest, hashToken, insertCode, insertGrant, insertRequest, pruneExpired, randomToken } from './repo.js';

const CHALLENGE_RE = /^[A-Za-z0-9_-]{43,128}$/;
const STATE_MAX = 500;

export type AuthorizeOutcome = { kind: 'page'; status: number; title: string; message: string } | { kind: 'redirect'; location: string };

const READ_ABILITY = 'Read your updates, inbox, weekly emails and contacts';

/** What the connector may do, in plain words, for the consent page and the docs. */
export const ABILITIES: readonly string[] = [
  READ_ABILITY,
  'Write suggested replies, and send a reply only when you confirm it',
  'Add contacts who agreed to get your emails',
  'Put someone on the Do not email list',
  'Pause a weekly email or stop all sending',
];

export const NEVER: readonly string[] = ['approve a weekly email', 'switch sending back on', 'change your settings'];

function single(query: Record<string, unknown>, key: string): string | null {
  const value = query[key];
  if (typeof value === 'string') return value;
  return null;
}

/**
 * Missing means "outreach". Some clients also ask for offline_access to get a refresh token; that
 * is harmless (refresh tokens are always given), so it is accepted. Anything else is refused.
 */
export function scopeAccepted(scope: string | null): boolean {
  const parts = (scope ?? '').split(/\s+/).filter(Boolean);
  return parts.every((p) => p === OAUTH_SCOPE || p === 'offline_access');
}

function problemPage(message: string): AuthorizeOutcome {
  return { kind: 'page', status: 400, title: 'This connection request does not work', message };
}

function redirectWith(uri: string, params: Record<string, string | null>): string {
  const url = new URL(uri);
  for (const [k, v] of Object.entries(params)) if (v !== null) url.searchParams.set(k, v);
  return url.toString();
}

/** Checks GET /oauth/authorize and parks a valid request; the browser goes on to the consent page. */
export function startAuthorization(store: Store, cfg: Config, query: Record<string, unknown>, now: Date): AuthorizeOutcome {
  pruneExpired(store, now);
  const clientId = single(query, 'client_id');
  const client = clientId ? getClient(store, clientId) : null;
  if (!client) return problemPage('The app asking to connect is not registered here. Remove the connector in Claude and add it again.');
  const redirectUri = single(query, 'redirect_uri');
  if (!redirectUri || !client.redirectUris.includes(redirectUri)) {
    return problemPage('The app asked to return to an address it did not register. Remove the connector in Claude and add it again.');
  }
  const state = single(query, 'state');
  const back = (error: string, description: string): AuthorizeOutcome => ({
    kind: 'redirect',
    location: redirectWith(redirectUri, { error, error_description: description, state: state ? state.slice(0, STATE_MAX) : null, iss: oauthIssuer(cfg) }),
  });
  if (state && state.length > STATE_MAX) return back('invalid_request', 'state is too long');
  if (single(query, 'response_type') !== 'code') return back('unsupported_response_type', 'Only response_type=code is supported.');
  const challenge = single(query, 'code_challenge');
  if (!challenge || !CHALLENGE_RE.test(challenge)) return back('invalid_request', 'A PKCE code_challenge is required.');
  if (single(query, 'code_challenge_method') !== 'S256') return back('invalid_request', 'code_challenge_method must be S256.');
  if (!scopeAccepted(single(query, 'scope'))) return back('invalid_scope', `The only scope is "${OAUTH_SCOPE}".`);
  const resource = single(query, 'resource');
  if (resource !== null && resource !== mcpResource(cfg)) return back('invalid_target', 'resource must be this server\'s /mcp address.');

  const id = randomToken();
  insertRequest(store, {
    id,
    clientId: client.id,
    redirectUri,
    state,
    codeChallenge: challenge,
    scope: OAUTH_SCOPE,
    resource,
    createdAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + REQUEST_MINUTES * 60_000).toISOString(),
  });
  return { kind: 'redirect', location: `/connect/allow?request=${encodeURIComponent(id)}` };
}

export class ConsentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConsentError';
  }
}

function liveRequest(store: Store, id: string, now: Date) {
  const request = getRequest(store, id);
  if (!request || Date.parse(request.expiresAt) <= now.getTime()) {
    throw new ConsentError('This connection request has expired. Go back to Claude and press Connect again.');
  }
  const client = getClient(store, request.clientId);
  if (!client) throw new ConsentError('The app asking to connect is no longer registered. Go back to Claude and add the connector again.');
  return { request, client };
}

export function consentView(store: Store, id: string, user: AuthUser, now: Date): OAuthConsentView {
  const { request, client } = liveRequest(store, id, now);
  return {
    requestId: request.id,
    clientName: client.name,
    clientUri: client.uri,
    redirectHost: new URL(request.redirectUri).host,
    // A viewer's connection only reads, so the page promises no more than that.
    abilities: user.role === 'viewer' ? [READ_ABILITY] : [...ABILITIES],
    userName: user.name,
    expiresAt: request.expiresAt,
  };
}

/**
 * The person's answer. Allow makes a grant tied to them (the connector acts with their role) and a
 * code that lives 60 seconds; either way the request is used up.
 */
export function decideConsent(
  store: Store,
  cfg: Config,
  id: string,
  user: AuthUser,
  allow: boolean,
  now: Date,
): { redirectTo: string; grantId: number | null; clientName: string } {
  const { request, client } = liveRequest(store, id, now);
  deleteRequest(store, request.id);
  const iss = oauthIssuer(cfg);
  if (!allow) {
    return { redirectTo: redirectWith(request.redirectUri, { error: 'access_denied', error_description: 'The person did not allow access.', state: request.state, iss }), grantId: null, clientName: client.name };
  }
  const grantId = insertGrant(store, client.id, user.id, request.scope, now);
  const code = randomToken();
  insertCode(store, {
    codeHash: hashToken(code),
    grantId,
    redirectUri: request.redirectUri,
    codeChallenge: request.codeChallenge,
    resource: request.resource,
    expiresAt: new Date(now.getTime() + CODE_SECONDS * 1000).toISOString(),
  });
  return { redirectTo: redirectWith(request.redirectUri, { code, state: request.state, iss }), grantId, clientName: client.name };
}
