/**
 * POST /mcp: the remote MCP endpoint for "Connect to Claude" (Streamable HTTP, stateless).
 *
 * Every call carries an OAuth access token. A missing or bad token answers 401 with the
 * WWW-Authenticate header that tells Claude where to sign in (RFC 9728). Each call gets a fresh
 * MCP server bound to the person behind the token, so the tools act with that person's role.
 */
import type { IncomingMessage } from 'node:http';
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { createMcpServer, type McpDeps } from '../mcp.js';
import { verifyBearer } from '../oauth/bearer.js';
import { mcpResource, OAUTH_SCOPE, resourceMetadataUrl } from '../oauth/metadata.js';
import type { Runtime } from '../runtime.js';
import { log } from '../util/log.js';
import { MinuteLimiter } from '../web/api/context.js';

export const MCP_BODY_LIMIT = 1024 * 1024;
export const MCP_CALLS_PER_MINUTE = 120;

/** Deps that read the runtime on every use, so settings saved in the app apply at once. */
export function mcpDepsFromRuntime(rt: Runtime): McpDeps {
  return {
    runtime: rt,
    get store() {
      return rt.store;
    },
    get cfg() {
      return rt.cfg;
    },
    get transport() {
      return rt.transport;
    },
    get llm() {
      return rt.llm;
    },
    now: () => rt.now(),
  };
}

function jsonRpcError(reply: FastifyReply, status: number, code: number, message: string): FastifyReply {
  return reply.code(status).type('application/json; charset=utf-8').send({ jsonrpc: '2.0', error: { code, message }, id: null });
}

function unauthorized(reply: FastifyReply, rt: Runtime, tokenSent: boolean): FastifyReply {
  const parts = [`resource_metadata="${resourceMetadataUrl(rt.cfg)}"`];
  if (tokenSent) parts.push('error="invalid_token"', 'error_description="The access token is not valid or has expired"');
  reply.header('WWW-Authenticate', `Bearer ${parts.join(', ')}`);
  return reply
    .code(401)
    .type('application/json; charset=utf-8')
    .send({ error: tokenSent ? 'invalid_token' : 'unauthorized', error_description: 'Connect to Claude again from the app: Settings, Connect to Claude.' });
}

function readJson(body: unknown): { ok: true; value: unknown } | { ok: false } {
  if (!Buffer.isBuffer(body) || body.length === 0) return { ok: false };
  try {
    return { ok: true, value: JSON.parse(body.toString('utf8')) as unknown };
  } catch {
    return { ok: false };
  }
}

export function registerMcpHttp(app: FastifyInstance, rt: Runtime, limiter = new MinuteLimiter(MCP_CALLS_PER_MINUTE)): void {
  const notAllowed = async (_request: unknown, reply: FastifyReply) =>
    reply.code(405).header('Allow', 'POST').type('application/json; charset=utf-8').send({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed: use POST.' }, id: null });
  app.get('/mcp', notAllowed);
  app.delete('/mcp', notAllowed);

  app.post('/mcp', { bodyLimit: MCP_BODY_LIMIT }, async (request, reply) => {
    const checked = verifyBearer(rt.store, request.headers.authorization, rt.now());
    if (!checked.ok) return unauthorized(reply, rt, checked.tokenSent);
    const { auth } = checked;
    if (!limiter.allow(`grant:${auth.grantId}`)) {
      reply.header('Retry-After', '60');
      return jsonRpcError(reply, 429, -32000, 'Too many calls. Please wait a minute and try again.');
    }
    const body = readJson(request.body);
    if (!body.ok) return jsonRpcError(reply, 400, -32700, 'The request is not valid JSON.');

    const server = createMcpServer(mcpDepsFromRuntime(rt), { user: auth.user, grantId: auth.grantId, clientName: auth.clientName });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    // From here the transport writes the answer itself; Fastify's hooks no longer run.
    reply.hijack();
    reply.raw.setHeader('Cache-Control', 'no-store');
    reply.raw.setHeader('X-Content-Type-Options', 'nosniff');
    reply.raw.on('close', () => {
      void transport.close().catch(() => undefined);
      void server.close().catch(() => undefined);
    });
    const raw = request.raw as IncomingMessage & { auth?: AuthInfo };
    raw.auth = {
      token: auth.token,
      clientId: auth.clientId,
      scopes: [OAUTH_SCOPE],
      expiresAt: auth.expiresAt,
      resource: new URL(mcpResource(rt.cfg)),
      extra: { grantId: auth.grantId, userId: auth.user.id },
    };
    try {
      await server.connect(transport);
      await transport.handleRequest(raw, reply.raw, body.value);
    } catch (err) {
      log.error('mcp request failed', { error: err instanceof Error ? err.message : 'unknown' });
      if (!reply.raw.headersSent) {
        reply.raw.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
        reply.raw.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32603, message: 'Something went wrong on our side.' }, id: null }));
      }
    }
    return reply;
  });
}
