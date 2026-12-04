import { beforeAll, describe, expect, it } from 'vitest';
import { insertUser } from '../src/auth/users.js';
import { MAX_CLIENTS, redirectUriProblem, registerClient } from '../src/oauth/register.js';
import { countClients, getClient, insertClient, insertGrant, revokeGrant } from '../src/oauth/repo.js';
import { OAuthError } from '../src/oauth/metadata.js';
import { oauthApp, REDIRECT } from './helpers/oauth.js';

beforeAll(() => {
  process.env.OUTREACH_SILENT = '1';
});

function register(app: ReturnType<typeof oauthApp>['app'], body: unknown) {
  return app.inject({ method: 'POST', url: '/oauth/register', headers: { 'content-type': 'application/json' }, payload: JSON.stringify(body) });
}

describe('dynamic client registration (RFC 7591)', () => {
  it('registers a public client by default, with no secret', async () => {
    const { app } = oauthApp();
    const res = await register(app, { client_name: 'Claude', redirect_uris: [REDIRECT] });
    expect(res.statusCode).toBe(201);
    expect(res.headers['cache-control']).toBe('no-store');
    const body = res.json() as Record<string, unknown>;
    expect(body).toMatchObject({ client_name: 'Claude', redirect_uris: [REDIRECT], token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'] });
    expect(String(body.client_id)).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(typeof body.client_id_issued_at).toBe('number');
    expect(body.client_secret).toBeUndefined();
  });

  it('gives a secret to clients that ask for one and stores only its hash', async () => {
    const { app, rt } = oauthApp();
    for (const method of ['client_secret_post', 'client_secret_basic']) {
      const res = await register(app, { client_name: 'Server app', redirect_uris: [REDIRECT], token_endpoint_auth_method: method });
      expect(res.statusCode).toBe(201);
      const body = res.json() as { client_id: string; client_secret: string; client_secret_expires_at: number };
      expect(body.client_secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(body.client_secret_expires_at).toBe(0);
      const row = rt.store.db.prepare('SELECT secret_hash, auth_method FROM oauth_clients WHERE id = ?').get(body.client_id) as { secret_hash: string; auth_method: string };
      expect(row.auth_method).toBe(method);
      expect(row.secret_hash).not.toContain(body.client_secret);
      expect(row.secret_hash).toMatch(/^[0-9a-f]{64}$/);
    }
    expect((await register(app, { redirect_uris: [REDIRECT], token_endpoint_auth_method: 'private_key_jwt' })).statusCode).toBe(400);
  });

  it('accepts https and http to this computer only, never fragments', () => {
    expect(redirectUriProblem('https://claude.ai/api/mcp/auth_callback')).toBeNull();
    expect(redirectUriProblem('http://localhost:6274/oauth/callback')).toBeNull();
    expect(redirectUriProblem('http://127.0.0.1:33418/callback')).toBeNull();
    expect(redirectUriProblem('http://claude.example.net/callback')).toMatch(/https/);
    expect(redirectUriProblem('https://claude.example.net/callback#frag')).toMatch(/fragment/);
    expect(redirectUriProblem('javascript:alert(1)')).not.toBeNull();
    expect(redirectUriProblem('not a url')).not.toBeNull();
  });

  it('refuses bad registrations with RFC error codes', async () => {
    const { app } = oauthApp();
    const none = await register(app, { client_name: 'x' });
    expect(none.statusCode).toBe(400);
    expect(none.json()).toMatchObject({ error: 'invalid_redirect_uri' });
    const plain = await register(app, { redirect_uris: ['http://evil.example.com/cb'] });
    expect(plain.json()).toMatchObject({ error: 'invalid_redirect_uri' });
    const grant = await register(app, { redirect_uris: [REDIRECT], grant_types: ['client_credentials'] });
    expect(grant.json()).toMatchObject({ error: 'invalid_client_metadata' });
    const notJson = await app.inject({ method: 'POST', url: '/oauth/register', headers: { 'content-type': 'application/json' }, payload: '{nope' });
    expect(notJson.statusCode).toBe(400);
  });

  it('cleans the name it will show and caps it at 80 characters', async () => {
    const { app } = oauthApp();
    const res = await register(app, { client_name: `Claude\u0000\u001b[31m ${'x'.repeat(200)}`, redirect_uris: [REDIRECT] });
    const name = (res.json() as { client_name: string }).client_name;
    expect(name.length).toBeLessThanOrEqual(80);
    expect(name).not.toMatch(/[\u0000-\u001f]/);
  });

  it('allows 20 registrations an hour from one address', async () => {
    const { app } = oauthApp();
    const codes: number[] = [];
    for (let i = 0; i < 21; i += 1) codes.push((await register(app, { redirect_uris: [REDIRECT] })).statusCode);
    expect(codes.slice(0, 20).every((c) => c === 201)).toBe(true);
    expect(codes[20]).toBe(429);
  });

  it('keeps a client page address only when it is https', () => {
    const { rt, clock } = oauthApp();
    const uriOf = (clientUri: string) => getClient(rt.store, registerClient(rt.store, { redirect_uris: [REDIRECT], client_uri: clientUri }, clock.now).client_id)?.uri;
    expect(uriOf('https://claude.example.net')).toBe('https://claude.example.net');
    expect(uriOf('http://localhost:3000')).toBeNull();
    expect(uriOf('javascript:alert(1)')).toBeNull();
  });

  it('keeps at most 500 apps: the oldest without a standing connection make room, connected ones never do', () => {
    const { rt, clock } = oauthApp();
    const store = rt.store;
    const owner = insertUser(store, { name: 'Asha', email: 'asha@example.com', role: 'owner', receivesApprovals: true, passwordHash: null }, clock.now);
    const ownerId = Number(owner.id);
    const at = (i: number) => new Date(clock.now.getTime() - (MAX_CLIENTS - i) * 60_000).toISOString();
    const grants: number[] = [];
    store.db.transaction(() => {
      for (let i = 0; i < MAX_CLIENTS; i += 1) {
        insertClient(store, { id: `client-${i}`, secretHash: null, authMethod: 'none', name: 'Claude', uri: null, redirectUris: [REDIRECT], createdAt: at(i) });
        grants.push(insertGrant(store, `client-${i}`, ownerId, 'outreach', new Date(at(i))));
      }
    })();
    // Every app still connected: nothing may be removed to make room.
    expect(() => registerClient(store, { redirect_uris: [REDIRECT] }, clock.now)).toThrow(OAuthError);
    expect(countClients(store)).toBe(MAX_CLIENTS);

    // Removing the oldest one in Settings makes room for exactly one more.
    revokeGrant(store, grants[0] as number, clock.now);
    const answer = registerClient(store, { client_name: 'Claude', redirect_uris: [REDIRECT] }, clock.now);
    expect(getClient(store, answer.client_id)).not.toBeNull();
    expect(getClient(store, 'client-0')).toBeNull();
    expect(getClient(store, 'client-1')).not.toBeNull();
    expect(countClients(store)).toBe(MAX_CLIENTS);
  });
});
