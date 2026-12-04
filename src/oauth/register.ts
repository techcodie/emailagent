/**
 * Dynamic client registration (RFC 7591). Claude registers itself the first time someone adds the
 * connector. Anyone can register, so a registration grants nothing: a person still signs in here
 * and presses Allow. The client's name is shown on the consent page escaped and "not verified".
 */
import type { Store } from '../db/store.js';
import { countClients, hashToken, insertClient, pruneUnusedClients, randomToken, type ClientAuthMethod } from './repo.js';
import { OAuthError, OAUTH_SCOPE } from './metadata.js';

export const MAX_CLIENTS = 500;
const NAME_MAX = 80;
const URIS_MAX = 10;
const URI_MAX = 2000;
const METHODS: readonly ClientAuthMethod[] = ['none', 'client_secret_post', 'client_secret_basic'];

export interface RegistrationAnswer {
  client_id: string;
  client_id_issued_at: number;
  client_secret?: string;
  client_secret_expires_at?: number;
  client_name: string;
  client_uri?: string;
  redirect_uris: string[];
  token_endpoint_auth_method: ClientAuthMethod;
  grant_types: string[];
  response_types: string[];
  scope: string;
}

/** https anywhere, or plain http only back to this computer (Claude Code and desktop apps). */
export function redirectUriProblem(value: string): string | null {
  if (value.length > URI_MAX) return 'redirect URI is too long';
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return 'redirect URI is not a valid URL';
  }
  if (value.includes('#')) return 'redirect URI must not have a fragment';
  if (url.username || url.password) return 'redirect URI must not carry a user name or password';
  if (url.protocol === 'https:') return null;
  if (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) return null;
  return 'redirect URI must use https (or http to localhost)';
}

function textField(body: Record<string, unknown>, key: string): string | null {
  const value = body[key];
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

/** Strips control characters and caps the length; the page escapes the rest. */
function cleanName(value: string | null): string {
  const name = (value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, NAME_MAX);
  return name || 'An app';
}

export function registerClient(store: Store, input: unknown, now: Date): RegistrationAnswer {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) throw new OAuthError('invalid_client_metadata', 'The registration must be a JSON object.');
  const body = input as Record<string, unknown>;
  const uris = body.redirect_uris;
  if (!Array.isArray(uris) || uris.length === 0 || uris.length > URIS_MAX || !uris.every((u): u is string => typeof u === 'string')) {
    throw new OAuthError('invalid_redirect_uri', 'redirect_uris must list 1 to 10 addresses.');
  }
  for (const uri of uris) {
    const problem = redirectUriProblem(uri);
    if (problem) throw new OAuthError('invalid_redirect_uri', problem);
  }
  const method = (textField(body, 'token_endpoint_auth_method') ?? 'none') as ClientAuthMethod;
  if (!METHODS.includes(method)) throw new OAuthError('invalid_client_metadata', 'token_endpoint_auth_method must be none, client_secret_post or client_secret_basic.');
  const grantTypes = body.grant_types;
  if (grantTypes !== undefined && (!Array.isArray(grantTypes) || grantTypes.some((g) => g !== 'authorization_code' && g !== 'refresh_token'))) {
    throw new OAuthError('invalid_client_metadata', 'Only the authorization_code and refresh_token grants are supported.');
  }
  const responseTypes = body.response_types;
  if (responseTypes !== undefined && (!Array.isArray(responseTypes) || responseTypes.some((r) => r !== 'code'))) {
    throw new OAuthError('invalid_client_metadata', 'Only the code response type is supported.');
  }
  // Only shown on the consent page: an address that is not https is left out rather than refused.
  const givenUri = textField(body, 'client_uri');
  const clientUri = givenUri && !redirectUriProblem(givenUri) && givenUri.toLowerCase().startsWith('https://') ? givenUri : null;

  pruneUnusedClients(store, MAX_CLIENTS - 1);
  if (countClients(store) >= MAX_CLIENTS) throw new OAuthError('temporarily_unavailable', 'Too many apps are registered. Remove some in Settings, Connected apps.', 503);

  const id = randomToken();
  const secret = method === 'none' ? null : randomToken();
  const name = cleanName(textField(body, 'client_name'));
  insertClient(store, {
    id,
    secretHash: secret ? hashToken(secret) : null,
    authMethod: method,
    name,
    uri: clientUri,
    redirectUris: uris,
    createdAt: now.toISOString(),
  });
  return {
    client_id: id,
    client_id_issued_at: Math.floor(now.getTime() / 1000),
    ...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {}),
    client_name: name,
    ...(clientUri ? { client_uri: clientUri } : {}),
    redirect_uris: uris,
    token_endpoint_auth_method: method,
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    scope: OAUTH_SCOPE,
  };
}
