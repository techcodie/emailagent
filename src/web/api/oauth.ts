/**
 * OAuth 2.1 for "Connect to Claude", and the remote MCP endpoint. Registered on the root app, not
 * under /api: these endpoints are called by Claude's servers, so they use their own rules (no
 * cookies, no CSRF header, RFC error bodies) instead of the app's.
 *
 *   GET  /.well-known/oauth-protected-resource[/mcp]   RFC 9728
 *   GET  /.well-known/oauth-authorization-server       RFC 8414
 *   POST /oauth/register                               RFC 7591
 *   GET  /oauth/authorize                              → the consent page in the app
 *   POST /oauth/token                                  codes (PKCE S256) and rotating refresh tokens
 *   POST /oauth/revoke                                 RFC 7009
 *   POST /mcp                                          Streamable HTTP, bearer token
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { registerMcpHttp } from '../../mcp/http.js';
import { startAuthorization } from '../../oauth/authorize.js';
import { authorizationServerMetadata, OAuthError, protectedResourceMetadata } from '../../oauth/metadata.js';
import { registerClient } from '../../oauth/register.js';
import { readTokenParams, revokeRequest, tokenRequest } from '../../oauth/token.js';
import type { Runtime } from '../../runtime.js';
import { log } from '../../util/log.js';
import * as pages from '../pages.js';
import { MinuteLimiter, type ApiPlugin } from './context.js';

export const REGISTRATIONS_PER_HOUR = 20;
/** Each valid authorize request is stored for ten minutes, so one address may not flood the table. */
export const AUTHORIZE_PER_MINUTE = 30;

/** Claude's servers (and browser-based clients) read these from anywhere; no cookies are involved. */
function cors(reply: FastifyReply): FastifyReply {
  return reply
    .header('Access-Control-Allow-Origin', '*')
    .header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
    .header('Access-Control-Allow-Headers', 'Authorization, Content-Type, MCP-Protocol-Version')
    .header('Access-Control-Max-Age', '600');
}

function sendJson(reply: FastifyReply, status: number, body: unknown): FastifyReply {
  return reply.code(status).header('Cache-Control', 'no-store').header('Pragma', 'no-cache').type('application/json; charset=utf-8').send(body);
}

function sendOAuthError(reply: FastifyReply, err: unknown, where: string): FastifyReply {
  if (err instanceof OAuthError) {
    if (err.code === 'invalid_client' && err.status === 401) reply.header('WWW-Authenticate', 'Basic realm="oauth"');
    return sendJson(reply, err.status, err.body());
  }
  log.error('oauth request failed', { where, error: err instanceof Error ? err.message : 'unknown' });
  return sendJson(reply, 500, { error: 'server_error', error_description: 'Something went wrong on our side.' });
}

/** At most `limit` hits per key in each hour. Memory only. */
class HourWindow {
  private readonly hits = new Map<string, { start: number; count: number }>();

  constructor(private readonly limit: number) {}

  allow(key: string, now: number): boolean {
    const entry = this.hits.get(key);
    if (!entry || now - entry.start >= 3_600_000) {
      if (this.hits.size >= 10_000) this.hits.clear();
      this.hits.set(key, { start: now, count: 1 });
      return true;
    }
    entry.count += 1;
    return entry.count <= this.limit;
  }
}

function query(request: FastifyRequest): Record<string, unknown> {
  return (request.query ?? {}) as Record<string, unknown>;
}

export function registerOAuthRoutes(app: FastifyInstance, rt: Runtime): void {
  const registrations = new HourWindow(REGISTRATIONS_PER_HOUR);
  const authorizations = new MinuteLimiter(AUTHORIZE_PER_MINUTE);

  const metadataRoutes: Array<[string, () => Record<string, unknown>]> = [
    ['/.well-known/oauth-protected-resource', () => protectedResourceMetadata(rt.cfg)],
    ['/.well-known/oauth-protected-resource/mcp', () => protectedResourceMetadata(rt.cfg)],
    ['/.well-known/oauth-authorization-server', () => authorizationServerMetadata(rt.cfg)],
  ];
  for (const [url, build] of metadataRoutes) {
    app.get(url, async (_request, reply) => cors(reply).code(200).header('Cache-Control', 'public, max-age=300').type('application/json; charset=utf-8').send(build()));
  }
  for (const url of [...metadataRoutes.map(([u]) => u), '/oauth/register', '/oauth/token', '/oauth/revoke']) {
    app.options(url, async (_request, reply) => cors(reply).code(204).send());
  }

  app.post('/oauth/register', async (request, reply) => {
    cors(reply);
    if (!registrations.allow(request.ip, Date.now())) {
      reply.header('Retry-After', '3600');
      return sendJson(reply, 429, { error: 'too_many_requests', error_description: 'Too many registrations from this address. Try again in an hour.' });
    }
    try {
      const params = Buffer.isBuffer(request.body) ? (JSON.parse(request.body.toString('utf8')) as unknown) : null;
      return sendJson(reply, 201, registerClient(rt.store, params, rt.now()));
    } catch (err) {
      if (err instanceof SyntaxError) return sendJson(reply, 400, { error: 'invalid_client_metadata', error_description: 'The registration must be JSON.' });
      return sendOAuthError(reply, err, 'register');
    }
  });

  app.get('/oauth/authorize', async (request, reply) => {
    if (!authorizations.allow(request.ip)) {
      reply.header('Retry-After', '60');
      return reply.code(429).type('text/html; charset=utf-8').send(pages.messagePage('Too many requests', ['Please wait a minute and try again.'], 'error'));
    }
    const outcome = startAuthorization(rt.store, rt.cfg, query(request), rt.now());
    if (outcome.kind === 'redirect') return reply.redirect(outcome.location, 302);
    return reply.code(outcome.status).type('text/html; charset=utf-8').send(pages.messagePage(outcome.title, [outcome.message], 'error'));
  });

  app.post('/oauth/token', async (request, reply) => {
    cors(reply);
    try {
      const params = readTokenParams(request.body, request.headers['content-type']);
      return sendJson(reply, 200, tokenRequest(rt.store, rt.cfg, { params, authorization: request.headers.authorization }, rt.now()));
    } catch (err) {
      return sendOAuthError(reply, err, 'token');
    }
  });

  app.post('/oauth/revoke', async (request, reply) => {
    cors(reply);
    try {
      const params = readTokenParams(request.body, request.headers['content-type']);
      const grantId = revokeRequest(rt.store, { params, authorization: request.headers.authorization }, rt.now());
      if (grantId !== null) rt.store.audit('claude (connected app)', 'oauth.revoke', null, { grantId, by: 'client' });
    } catch {
      // RFC 7009: the answer is the same whatever happened.
    }
    return sendJson(reply, 200, {});
  });

  registerMcpHttp(app, rt);
}

export const oauthPlugin: ApiPlugin = (app, ctx) => {
  registerOAuthRoutes(app, ctx.runtime);
};
