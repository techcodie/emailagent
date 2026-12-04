/**
 * The whole "Connect to Claude" flow, end to end, with the MCP SDK's own client over real HTTP:
 * discovery from the 401, dynamic registration, sign-in and Allow, the code exchange with PKCE,
 * tool calls, a refresh the client does by itself once the access token expires, and the end of
 * access when the owner removes the app in Settings.
 */
import { createServer } from 'node:net';
import { UnauthorizedError, type OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { OAuthClientInformationMixed, OAuthClientMetadata, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { V2_TOOLS } from '../src/mcp/tools-v2.js';
import { addUser, signedIn } from './helpers/app.js';
import { oauthApp } from './helpers/oauth.js';

const CALLBACK = 'http://localhost:4699/callback';

/** What Claude keeps between steps, in memory; redirectToAuthorization only records the address. */
class TestProvider implements OAuthClientProvider {
  info: OAuthClientInformationMixed | undefined;
  saved: OAuthTokens | undefined;
  verifier = '';
  authorizationUrl: URL | null = null;

  get redirectUrl(): string {
    return CALLBACK;
  }

  get clientMetadata(): OAuthClientMetadata {
    return { client_name: 'Claude', redirect_uris: [CALLBACK], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' };
  }

  clientInformation(): OAuthClientInformationMixed | undefined {
    return this.info;
  }

  saveClientInformation(info: OAuthClientInformationMixed): void {
    this.info = info;
  }

  tokens(): OAuthTokens | undefined {
    return this.saved;
  }

  saveTokens(tokens: OAuthTokens): void {
    this.saved = tokens;
  }

  redirectToAuthorization(url: URL): void {
    this.authorizationUrl = url;
  }

  saveCodeVerifier(verifier: string): void {
    this.verifier = verifier;
  }

  codeVerifier(): string {
    return this.verifier;
  }
}

/** 4621 as planned, or the next free port in this project's range. */
async function freePort(): Promise<number> {
  for (let port = 4621; port <= 4629; port += 1) {
    const free = await new Promise<boolean>((resolve) => {
      const probe = createServer();
      probe.once('error', () => resolve(false));
      probe.listen(port, '127.0.0.1', () => probe.close(() => resolve(true)));
    });
    if (free) return port;
  }
  throw new Error('No free port between 4621 and 4629');
}

let app: FastifyInstance | null = null;
afterAll(async () => {
  await app?.close();
});
beforeAll(() => {
  process.env.OUTREACH_SILENT = '1';
});

describe('Connect to Claude, end to end', () => {
  it('connects with OAuth, calls tools, refreshes by itself, and stops when the app is removed', async () => {
    const port = await freePort();
    const base = `http://127.0.0.1:${port}`;
    const t = oauthApp({ PUBLIC_BASE_URL: base, HOST: '127.0.0.1', PORT: String(port) });
    app = t.app;
    await t.app.listen({ host: '127.0.0.1', port });
    await addUser(t.rt, 'owner@example.com', 'owner', 'Anil');
    const owner = await signedIn(t.app, 'owner@example.com');
    expect(((await owner.get('/api/connect')).json() as { lastConnectedAt: string | null }).lastConnectedAt).toBeNull();

    const provider = new TestProvider();
    const mcpUrl = new URL(`${base}/mcp`);

    // 1. The first try has no token: the client discovers the server, registers and asks to sign in.
    const first = new StreamableHTTPClientTransport(mcpUrl, { authProvider: provider });
    await expect(new Client({ name: 'Claude', version: '1.0.0' }).connect(first)).rejects.toBeInstanceOf(UnauthorizedError);
    expect(provider.info?.client_id).toBeTruthy();
    const authUrl = provider.authorizationUrl;
    expect(authUrl?.origin).toBe(base);
    expect(authUrl?.pathname).toBe('/oauth/authorize');
    expect(authUrl?.searchParams.get('code_challenge_method')).toBe('S256');
    expect(authUrl?.searchParams.get('resource')).toBe(`${base}/mcp`);

    // 2. The person follows the link, signs in (already) and presses Allow on the consent page.
    const authorize = await t.app.inject({ method: 'GET', url: `${authUrl?.pathname ?? ''}${authUrl?.search ?? ''}` });
    expect(authorize.statusCode).toBe(302);
    const requestId = new URL(String(authorize.headers.location), base).searchParams.get('request') ?? '';
    const consent = await owner.get(`/api/oauth/requests/${requestId}`);
    expect(consent.json()).toMatchObject({ clientName: 'Claude', redirectHost: 'localhost:4699', userName: 'Anil' });
    const decision = await owner.post(`/api/oauth/requests/${requestId}/decision`, { allow: true });
    const redirectTo = new URL((decision.json() as { redirectTo: string }).redirectTo);
    expect(`${redirectTo.origin}${redirectTo.pathname}`).toBe(CALLBACK);
    const code = redirectTo.searchParams.get('code') ?? '';

    // 3. Claude finishes the sign-in with the code and connects again.
    await first.finishAuth(code);
    expect(provider.saved?.access_token).toBeTruthy();
    const transport = new StreamableHTTPClientTransport(mcpUrl, { authProvider: provider });
    const client = new Client({ name: 'Claude', version: '1.0.0' });
    await client.connect(transport);
    const { tools } = await client.listTools();
    const names = tools.map((tool) => tool.name);
    for (const name of V2_TOOLS) expect(names).toContain(name);

    const overview = await client.callTool({ name: 'get_overview', arguments: {} });
    expect('isError' in overview ? overview.isError : undefined).not.toBe(true);
    const view = (await owner.get('/api/connect')).json() as { lastConnectedAt: string | null; lastClientName: string | null; apps: Array<{ id: number }> };
    expect(view.lastConnectedAt).not.toBeNull();
    expect(view.lastClientName).toBe('Claude');
    expect(view.apps).toHaveLength(1);

    // 4. An hour later the access token has expired: the client refreshes by itself.
    const before = provider.saved?.access_token;
    t.clock.advance(61 * 60_000);
    const later = await client.callTool({ name: 'get_settings_summary', arguments: {} });
    expect('isError' in later ? later.isError : undefined).not.toBe(true);
    expect(provider.saved?.access_token).not.toBe(before);

    // 5. The owner removes the app in Settings: the next call fails.
    expect((await owner.post(`/api/connect/apps/${view.apps[0]?.id ?? 0}`, {}, 'DELETE')).statusCode).toBe(200);
    await expect(client.callTool({ name: 'get_settings_summary', arguments: {} })).rejects.toThrow();
    await client.close().catch(() => undefined);
  }, 30_000);
});
