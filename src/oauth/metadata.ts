/**
 * The addresses Claude discovers before it connects: the protected resource (RFC 9728) points at
 * this app as the authorization server, whose metadata (RFC 8414) lists the endpoints. Everything
 * is built from PUBLIC_BASE_URL, so the documents follow the address the owner set.
 */
import type { Config } from '../config.js';

/** The one scope: everything the connector may do, limited further by the person's role. */
export const OAUTH_SCOPE = 'outreach';
export const ACCESS_TOKEN_SECONDS = 3600;
export const REFRESH_TOKEN_DAYS = 30;
export const CODE_SECONDS = 60;
export const REQUEST_MINUTES = 10;

/** The issuer: the origin of PUBLIC_BASE_URL (a path there is ignored; the Connect page warns). */
export function oauthIssuer(cfg: Config): string {
  return new URL(cfg.web.publicBaseUrl).origin;
}

/** True when PUBLIC_BASE_URL has a path, which the connector cannot use. */
export function baseHasPath(cfg: Config): boolean {
  const { pathname, search } = new URL(cfg.web.publicBaseUrl);
  return (pathname !== '/' && pathname !== '') || search !== '';
}

export function mcpResource(cfg: Config): string {
  return `${oauthIssuer(cfg)}/mcp`;
}

export function resourceMetadataUrl(cfg: Config): string {
  return `${oauthIssuer(cfg)}/.well-known/oauth-protected-resource/mcp`;
}

export function protectedResourceMetadata(cfg: Config): Record<string, unknown> {
  return {
    resource: mcpResource(cfg),
    authorization_servers: [oauthIssuer(cfg)],
    scopes_supported: [OAUTH_SCOPE],
    bearer_methods_supported: ['header'],
    resource_name: `${cfg.platform.name} outreach`,
  };
}

export function authorizationServerMetadata(cfg: Config): Record<string, unknown> {
  const base = oauthIssuer(cfg);
  return {
    issuer: base,
    authorization_endpoint: `${base}/oauth/authorize`,
    token_endpoint: `${base}/oauth/token`,
    registration_endpoint: `${base}/oauth/register`,
    revocation_endpoint: `${base}/oauth/revoke`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
    revocation_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
    scopes_supported: [OAUTH_SCOPE],
    // The answer on the return address carries `iss` (RFC 9207), so a client can tell servers apart.
    authorization_response_iss_parameter_supported: true,
    service_documentation: `${base}/connect`,
  };
}

/** Claude on the web and phone reaches only a public https address. */
export function isPublicHttps(cfg: Config): boolean {
  const url = new URL(cfg.web.publicBaseUrl);
  if (url.protocol !== 'https:') return false;
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host === '::1') return false;
  if (/^(127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(host)) return false;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(host)) return false;
  return true;
}

/** An OAuth error answer (RFC 6749 section 5.2): `error`, `error_description`, and the HTTP status. */
export class OAuthError extends Error {
  constructor(
    readonly code: string,
    readonly description: string,
    readonly status = 400,
  ) {
    super(description);
    this.name = 'OAuthError';
  }

  body(): { error: string; error_description: string } {
    return { error: this.code, error_description: this.description };
  }
}
