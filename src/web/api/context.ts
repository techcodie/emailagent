/**
 * The plumbing every JSON endpoint shares. A plugin registers each route with `ctx.route`, which
 * requires an access level, so no route is public by accident. Errors answer as `ApiErrorBody`.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest, HTTPMethods } from 'fastify';
import type { z } from 'zod';
import type { Access, ApiEndpointKey, ApiEndpoints, ApiErrorBody, ApiErrorCode, SetupSummary, UpdateItem } from '../../api/contract.js';
import { hasRole, type AuthUser } from '../../auth/types.js';
import type { Runtime } from '../../runtime.js';
import { publishUpdate, type NewUpdate } from '../../updates/publish.js';
import { log } from '../../util/log.js';

export class ApiHttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: ApiErrorCode,
    message: string,
    readonly fields?: Record<string, string>,
  ) {
    super(message);
    this.name = 'ApiHttpError';
  }
}

/** A 429 that says when to try again (sent as Retry-After). */
export class RateLimitedError extends ApiHttpError {
  constructor(
    message: string,
    readonly retryAfterSeconds: number,
  ) {
    super(429, 'rate_limited', message);
    this.name = 'RateLimitedError';
  }
}

/**
 * What a handler receives. `query` and `body` are as the browser sent them: each handler checks
 * them with zod through `parseBody` / `parseQuery` before use.
 */
export interface ApiRequest<K extends ApiEndpointKey> {
  params: Record<string, string>;
  query: ApiEndpoints[K]['query'];
  body: ApiEndpoints[K]['body'];
  user: AuthUser | null;
  raw: FastifyRequest;
}

export interface RouteOptions {
  bodyLimit?: number;
  /** Extra limit for this route, per signed-in user (or per IP before sign-in). */
  rateLimitPerMinute?: number;
}

export interface ApiContext {
  runtime: Runtime;
  /** Registers a route; `access` is required, so no route is public by accident. */
  route<K extends ApiEndpointKey>(
    key: K,
    access: ApiEndpoints[K]['access'],
    handler: (req: ApiRequest<K>) => Promise<ApiEndpoints[K]['response']> | ApiEndpoints[K]['response'],
    opts?: RouteOptions,
  ): void;
  /** A route that answers something other than JSON (previews, CSV, the logo). GET or POST only. */
  raw(method: 'GET' | 'POST', url: string, access: Access, handler: (request: FastifyRequest, reply: FastifyReply) => Promise<unknown>): void;
  user(request: FastifyRequest): AuthUser | null;
  /** The audit actor for a person in the app, e.g. "app (Anil)". */
  actor(user: AuthUser): string;
  publish(update: NewUpdate): UpdateItem | null;
}

export type ApiPlugin = (app: FastifyInstance, ctx: ApiContext) => Promise<void> | void;

// ---------------------------------------------------------------------------
// Per-request state set by the session hook in server.ts
// ---------------------------------------------------------------------------

export interface RequestState {
  user: AuthUser | null;
  /** SHA-256 of the session id, when signed in. */
  sessionHash: string | null;
  /** The pre-session cookie value, before sign-in. */
  pre: string | null;
  /** Set-Cookie lines a handler queued (sign-in, sign-out); sent with the answer. */
  cookies: string[];
}

const states = new WeakMap<FastifyRequest, RequestState>();

export function setRequestState(request: FastifyRequest, state: RequestState): void {
  states.set(request, state);
}

export function requestState(request: FastifyRequest): RequestState {
  let state = states.get(request);
  if (!state) {
    state = { user: null, sessionHash: null, pre: null, cookies: [] };
    states.set(request, state);
  }
  return state;
}

// ---------------------------------------------------------------------------
// The setup summary is computed by the setup plugin when it is registered
// ---------------------------------------------------------------------------

export type SetupSummaryProvider = (rt: Runtime, request: FastifyRequest) => SetupSummary;
let setupSummaryProvider: SetupSummaryProvider | null = null;

/** The setup plugin registers how the wizard's next step is worked out. */
export function setSetupSummaryProvider(provider: SetupSummaryProvider | null): void {
  setupSummaryProvider = provider;
}

export function currentSetupSummaryProvider(): SetupSummaryProvider | null {
  return setupSummaryProvider;
}

// ---------------------------------------------------------------------------
// Helpers for handlers
// ---------------------------------------------------------------------------

/** Checks a body with zod. Throws 400 with a message per field. */
export function parseBody<S extends z.ZodType>(schema: S, body: unknown): z.infer<S> {
  const result = schema.safeParse(body ?? {});
  if (result.success) return result.data;
  const fields: Record<string, string> = {};
  for (const issue of result.error.issues) {
    const key = issue.path.map(String).join('.') || 'body';
    if (!(key in fields)) fields[key] = issue.message;
  }
  throw new ApiHttpError(400, 'bad_request', 'Please check the highlighted fields.', fields);
}

/** Checks a query string with zod (values arrive as text). */
export function parseQuery<S extends z.ZodType>(schema: S, query: unknown): z.infer<S> {
  return parseBody(schema, query ?? {});
}

/** A positive whole-number path parameter, or 404. */
export function idParam(params: Record<string, string>, name = 'id'): number {
  const value = params[name] ?? '';
  if (!/^[1-9]\d{0,9}$/.test(value)) throw new ApiHttpError(404, 'not_found', 'That item does not exist.');
  return Number(value);
}

/** The signed-in user (every route with a role has one). */
export function requireUser(req: { user: AuthUser | null }): AuthUser {
  if (!req.user) throw new ApiHttpError(401, 'not_signed_in', 'Please sign in.');
  return req.user;
}

export function errorBody(code: ApiErrorCode, message: string, fields?: Record<string, string>): ApiErrorBody {
  return fields && Object.keys(fields).length > 0 ? { error: { code, message, fields } } : { error: { code, message } };
}

export function sendApiError(reply: FastifyReply, err: unknown, route: string): FastifyReply {
  if (err instanceof ApiHttpError) {
    if (err instanceof RateLimitedError) reply.header('Retry-After', String(err.retryAfterSeconds));
    else if (err.status === 429) reply.header('Retry-After', '60');
    return reply.code(err.status).type('application/json; charset=utf-8').send(errorBody(err.code, err.message, err.fields));
  }
  const status = statusOf(err);
  if (status === 413) return reply.code(413).send(errorBody('too_large', 'That is too large to upload.'));
  if (status >= 400 && status < 500) return reply.code(400).send(errorBody('bad_request', 'The request could not be read.'));
  log.error('api request failed', { route, error: err instanceof Error ? err.message : 'unknown' });
  return reply.code(500).type('application/json; charset=utf-8').send(errorBody('server_error', 'Something went wrong on our side. Please try again.'));
}

function statusOf(err: unknown): number {
  if (typeof err !== 'object' || err === null || !('statusCode' in err)) return 500;
  const code = err.statusCode;
  return typeof code === 'number' ? code : 500;
}

/** Access check shared by JSON and raw routes. Throws 401 or 403. */
export function checkAccess(access: Access, user: AuthUser | null): void {
  if (access === 'public') return;
  if (!user) throw new ApiHttpError(401, 'not_signed_in', 'Please sign in.');
  if (!hasRole(user, access)) throw new ApiHttpError(403, 'forbidden', 'Your role does not allow this. Ask the owner.');
}

// ---------------------------------------------------------------------------
// The context itself
// ---------------------------------------------------------------------------

const DEFAULT_BODY_LIMIT = 64 * 1024;

export function createApiContext(app: FastifyInstance, runtime: Runtime): ApiContext {
  const ctx: ApiContext = {
    runtime,
    route(key, access, handler, opts = {}) {
      const space = key.indexOf(' ');
      const method = key.slice(0, space) as HTTPMethods;
      const url = key.slice(space + 1);
      const limiter = opts.rateLimitPerMinute ? new MinuteLimiter(opts.rateLimitPerMinute) : null;
      app.route({
        method,
        url,
        bodyLimit: opts.bodyLimit ?? DEFAULT_BODY_LIMIT,
        handler: async (request, reply) => {
          try {
            const { user } = requestState(request);
            checkAccess(access, user);
            if (limiter && !limiter.allow(user ? `u:${user.id}` : `i:${request.ip}`)) {
              throw new ApiHttpError(429, 'rate_limited', 'That was a lot of requests. Please wait a minute and try again.');
            }
            const result = await handler({
              params: (request.params ?? {}) as Record<string, string>,
              query: (request.query ?? {}) as never,
              body: readJsonBody(request.body) as never,
              user,
              raw: request,
            });
            applyCookies(request, reply);
            return reply.type('application/json; charset=utf-8').send(result);
          } catch (err) {
            applyCookies(request, reply);
            return sendApiError(reply, err, key);
          }
        },
      });
    },
    raw(method, url, access, handler) {
      app.route({
        method,
        url,
        handler: async (request, reply) => {
          try {
            checkAccess(access, requestState(request).user);
            return await handler(request, reply);
          } catch (err) {
            return sendApiError(reply, err, `${method} ${url}`);
          }
        },
      });
    },
    user: (request) => requestState(request).user,
    actor: (user) => `app (${user.name})`,
    publish: (update) => publishUpdate(runtime.store, update),
  };
  return ctx;
}

function applyCookies(request: FastifyRequest, reply: FastifyReply): void {
  const { cookies } = requestState(request);
  if (cookies.length > 0) reply.header('Set-Cookie', cookies);
}

/** Bodies arrive as raw bytes (see server.ts); JSON routes parse them here. */
function readJsonBody(body: unknown): unknown {
  if (!Buffer.isBuffer(body) || body.length === 0) return undefined;
  try {
    return JSON.parse(body.toString('utf8')) as unknown;
  } catch {
    throw new ApiHttpError(400, 'bad_request', 'The request could not be read.');
  }
}

/** At most `perMinute` hits per key in each one-minute window. Memory only. */
export class MinuteLimiter {
  private readonly hits = new Map<string, { start: number; count: number }>();

  constructor(
    private readonly perMinute: number,
    private readonly clock: () => number = Date.now,
  ) {}

  allow(key: string): boolean {
    const now = this.clock();
    const entry = this.hits.get(key);
    if (!entry || now - entry.start >= 60_000) {
      if (this.hits.size >= 10_000) this.hits.clear();
      this.hits.set(key, { start: now, count: 1 });
      return true;
    }
    entry.count += 1;
    return entry.count <= this.perMinute;
  }
}
