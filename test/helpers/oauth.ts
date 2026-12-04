/** Shared pieces for the "Connect to Claude" tests: an app with a clock to move, PKCE, and the sign-in dance. */
import { createHash, randomBytes } from 'node:crypto';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { loadConfig } from '../../src/config.js';
import { createRuntime, type Runtime } from '../../src/runtime.js';
import { MemoryTransport } from '../../src/send/transport.js';
import { buildServer, serverDepsFromRuntime } from '../../src/web/server.js';
import { signedIn, type Browser } from './app.js';
import { memoryStore, testEnv } from './config.js';

export const BASE = 'https://agent.example.com';
export const RESOURCE = `${BASE}/mcp`;
export const REDIRECT = 'https://claude.example.net/api/mcp/auth_callback';

export interface Clock {
  now: Date;
  advance(ms: number): void;
}

export interface OAuthTestApp {
  app: FastifyInstance;
  rt: Runtime;
  clock: Clock;
}

export function oauthApp(overrides: Record<string, string> = {}): OAuthTestApp {
  const cfg = loadConfig(testEnv(overrides));
  const clock: Clock = {
    now: new Date('2026-12-07T04:30:00.000Z'),
    advance(ms) {
      this.now = new Date(this.now.getTime() + ms);
    },
  };
  const rt = createRuntime({ cfg, store: memoryStore(), transport: new MemoryTransport(), llm: null, now: () => clock.now });
  const app = buildServer(serverDepsFromRuntime(rt));
  return { app, rt, clock };
}

export function pkce(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}

export async function registerClient(app: FastifyInstance, body: Record<string, unknown> = {}): Promise<{ client_id: string; client_secret?: string }> {
  const res = await app.inject({
    method: 'POST',
    url: '/oauth/register',
    headers: { 'content-type': 'application/json' },
    payload: JSON.stringify({ client_name: 'Claude', redirect_uris: [REDIRECT], ...body }),
  });
  if (res.statusCode !== 201) throw new Error(`registration failed: ${res.statusCode} ${res.body}`);
  return res.json() as { client_id: string; client_secret?: string };
}

export function authorizeUrl(clientId: string, challenge: string, extra: Record<string, string> = {}): string {
  const q = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: REDIRECT,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state: 'state-123',
    scope: 'outreach',
    resource: RESOURCE,
    ...extra,
  });
  return `/oauth/authorize?${q.toString()}`;
}

/** /oauth/authorize, then the consent page's decision as the signed-in browser. Returns the redirect. */
export async function consent(app: FastifyInstance, b: Browser, clientId: string, challenge: string, allow = true): Promise<URL> {
  const start = await app.inject({ method: 'GET', url: authorizeUrl(clientId, challenge) });
  if (start.statusCode !== 302) throw new Error(`authorize failed: ${start.statusCode} ${start.body}`);
  const location = new URL(String(start.headers.location), BASE);
  const requestId = location.searchParams.get('request') ?? '';
  const decision = await b.post(`/api/oauth/requests/${requestId}/decision`, { allow });
  if (decision.statusCode !== 200) throw new Error(`decision failed: ${decision.statusCode} ${decision.body}`);
  return new URL((decision.json() as { redirectTo: string }).redirectTo);
}

export function form(app: FastifyInstance, url: string, params: Record<string, string>, headers: Record<string, string> = {}): Promise<LightMyRequestResponse> {
  return app.inject({ method: 'POST', url, headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers }, payload: new URLSearchParams(params).toString() });
}

export interface Tokens {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  token_type: string;
  scope: string;
}

/** Registers a public client, allows it as `email`, and swaps the code for tokens. */
export async function connectedClient(app: FastifyInstance, email: string): Promise<{ clientId: string; tokens: Tokens; browser: Browser }> {
  const browser = await signedIn(app, email);
  const { client_id } = await registerClient(app);
  const { verifier, challenge } = pkce();
  const back = await consent(app, browser, client_id, challenge);
  const res = await form(app, '/oauth/token', {
    grant_type: 'authorization_code',
    code: back.searchParams.get('code') ?? '',
    redirect_uri: REDIRECT,
    code_verifier: verifier,
    client_id,
    resource: RESOURCE,
  });
  if (res.statusCode !== 200) throw new Error(`token failed: ${res.statusCode} ${res.body}`);
  return { clientId: client_id, tokens: res.json() as Tokens, browser };
}
