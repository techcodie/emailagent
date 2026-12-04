import { beforeAll, describe, expect, it } from 'vitest';
import { verifyBearer } from '../src/oauth/bearer.js';
import { addUser, signedIn } from './helpers/app.js';
import { connectedClient, consent, form, oauthApp, pkce, REDIRECT, registerClient, RESOURCE, type Tokens } from './helpers/oauth.js';

beforeAll(() => {
  process.env.OUTREACH_SILENT = '1';
});

async function setup() {
  const t = oauthApp();
  await addUser(t.rt, 'owner@example.com', 'owner', 'Anil');
  return t;
}

function grantRevoked(rt: ReturnType<typeof oauthApp>['rt']): boolean {
  const row = rt.store.db.prepare('SELECT revoked_at FROM oauth_grants ORDER BY id DESC LIMIT 1').get() as { revoked_at: string | null };
  return row.revoked_at !== null;
}

describe('POST /oauth/token: authorization codes with PKCE', () => {
  it('swaps a code and the right verifier for a token pair, without caching', async () => {
    const { app, rt } = await setup();
    const b = await signedIn(app, 'owner@example.com');
    const { client_id } = await registerClient(app);
    const { verifier, challenge } = pkce();
    const code = (await consent(app, b, client_id, challenge)).searchParams.get('code') ?? '';

    const wrong = await form(app, '/oauth/token', { grant_type: 'authorization_code', code, redirect_uri: REDIRECT, code_verifier: pkce().verifier, client_id });
    expect(wrong.statusCode).toBe(400);
    expect(wrong.json()).toMatchObject({ error: 'invalid_grant' });

    const res = await form(app, '/oauth/token', { grant_type: 'authorization_code', code, redirect_uri: REDIRECT, code_verifier: verifier, client_id, resource: RESOURCE });
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const tokens = res.json() as Tokens;
    expect(tokens).toMatchObject({ token_type: 'Bearer', expires_in: 3600, scope: 'outreach' });
    expect(tokens.access_token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(tokens.refresh_token).not.toBe(tokens.access_token);
    const stored = rt.store.db.prepare('SELECT token_hash FROM oauth_tokens').all() as Array<{ token_hash: string }>;
    expect(stored.map((s) => s.token_hash)).not.toContain(tokens.access_token);
  });

  it('refuses a second use of a code and revokes what the first use gave', async () => {
    const { app, rt } = await setup();
    const b = await signedIn(app, 'owner@example.com');
    const { client_id } = await registerClient(app);
    const { verifier, challenge } = pkce();
    const code = (await consent(app, b, client_id, challenge)).searchParams.get('code') ?? '';
    const params = { grant_type: 'authorization_code', code, redirect_uri: REDIRECT, code_verifier: verifier, client_id };
    const first = (await form(app, '/oauth/token', params)).json() as Tokens;
    expect(verifyBearer(rt.store, `Bearer ${first.access_token}`, rt.now()).ok).toBe(true);
    const again = await form(app, '/oauth/token', params);
    expect(again.json()).toMatchObject({ error: 'invalid_grant' });
    expect(grantRevoked(rt)).toBe(true);
    expect(verifyBearer(rt.store, `Bearer ${first.access_token}`, rt.now()).ok).toBe(false);
  });

  it('lets a code live 60 seconds and checks the redirect URI and resource', async () => {
    const { app, clock } = await setup();
    const b = await signedIn(app, 'owner@example.com');
    const { client_id } = await registerClient(app);
    const p1 = pkce();
    const code1 = (await consent(app, b, client_id, p1.challenge)).searchParams.get('code') ?? '';
    const badRedirect = await form(app, '/oauth/token', { grant_type: 'authorization_code', code: code1, redirect_uri: 'https://claude.example.net/other', code_verifier: p1.verifier, client_id });
    expect(badRedirect.json()).toMatchObject({ error: 'invalid_grant' });
    const badResource = await form(app, '/oauth/token', { grant_type: 'authorization_code', code: code1, redirect_uri: REDIRECT, code_verifier: p1.verifier, client_id, resource: 'https://other.example.com/mcp' });
    expect(badResource.json()).toMatchObject({ error: 'invalid_target' });

    const p2 = pkce();
    const code2 = (await consent(app, b, client_id, p2.challenge)).searchParams.get('code') ?? '';
    clock.advance(61_000);
    const late = await form(app, '/oauth/token', { grant_type: 'authorization_code', code: code2, redirect_uri: REDIRECT, code_verifier: p2.verifier, client_id });
    expect(late.json()).toMatchObject({ error: 'invalid_grant', error_description: 'The code has expired.' });
  });

  it('accepts a JSON body too, and refuses unknown grant types', async () => {
    const { app } = await setup();
    const res = await app.inject({ method: 'POST', url: '/oauth/token', headers: { 'content-type': 'application/json' }, payload: JSON.stringify({ grant_type: 'password', username: 'a', password: 'b' }) });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: 'unsupported_grant_type' });
  });
});

describe('refresh tokens', () => {
  it('rotate on every use; a reused refresh token revokes the whole grant', async () => {
    const { app, rt } = await setup();
    const { clientId, tokens } = await connectedClient(app, 'owner@example.com');
    const next = await form(app, '/oauth/token', { grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: clientId });
    expect(next.statusCode).toBe(200);
    const pair = next.json() as Tokens;
    expect(pair.refresh_token).not.toBe(tokens.refresh_token);
    expect(verifyBearer(rt.store, `Bearer ${pair.access_token}`, rt.now()).ok).toBe(true);

    const reused = await form(app, '/oauth/token', { grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: clientId });
    expect(reused.json()).toMatchObject({ error: 'invalid_grant' });
    expect(grantRevoked(rt)).toBe(true);
    expect(verifyBearer(rt.store, `Bearer ${pair.access_token}`, rt.now()).ok).toBe(false);
    const after = await form(app, '/oauth/token', { grant_type: 'refresh_token', refresh_token: pair.refresh_token, client_id: clientId });
    expect(after.json()).toMatchObject({ error: 'invalid_grant' });
  });

  it('access tokens last an hour and refresh tokens 30 days', async () => {
    const { app, rt, clock } = await setup();
    const { clientId, tokens } = await connectedClient(app, 'owner@example.com');
    clock.advance(59 * 60_000);
    expect(verifyBearer(rt.store, `Bearer ${tokens.access_token}`, rt.now()).ok).toBe(true);
    clock.advance(2 * 60_000);
    expect(verifyBearer(rt.store, `Bearer ${tokens.access_token}`, rt.now()).ok).toBe(false);
    clock.advance(31 * 86_400_000);
    const late = await form(app, '/oauth/token', { grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: clientId });
    expect(late.json()).toMatchObject({ error: 'invalid_grant' });
  });

  it('refuses a refresh token sent by another client', async () => {
    const { app } = await setup();
    const { tokens } = await connectedClient(app, 'owner@example.com');
    const other = await registerClient(app);
    const res = await form(app, '/oauth/token', { grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: other.client_id });
    expect(res.json()).toMatchObject({ error: 'invalid_grant' });
  });
});

describe('client secrets', () => {
  it('checks client_secret_basic and client_secret_post by the registered method', async () => {
    const { app } = await setup();
    const b = await signedIn(app, 'owner@example.com');
    for (const method of ['client_secret_basic', 'client_secret_post'] as const) {
      const client = await registerClient(app, { token_endpoint_auth_method: method });
      const secret = client.client_secret ?? '';
      const { verifier, challenge } = pkce();
      const code = (await consent(app, b, client.client_id, challenge)).searchParams.get('code') ?? '';
      const params = { grant_type: 'authorization_code', code, redirect_uri: REDIRECT, code_verifier: verifier };
      const basic = (s: string) => ({ authorization: `Basic ${Buffer.from(`${encodeURIComponent(client.client_id)}:${encodeURIComponent(s)}`).toString('base64')}` });
      const wrong =
        method === 'client_secret_basic'
          ? await form(app, '/oauth/token', params, basic('wrong-secret'))
          : await form(app, '/oauth/token', { ...params, client_id: client.client_id, client_secret: 'wrong-secret' });
      expect(wrong.statusCode).toBe(401);
      expect(wrong.json()).toMatchObject({ error: 'invalid_client' });
      const noSecret = await form(app, '/oauth/token', { ...params, client_id: client.client_id });
      expect(noSecret.statusCode).toBe(401);
      const right =
        method === 'client_secret_basic'
          ? await form(app, '/oauth/token', params, basic(secret))
          : await form(app, '/oauth/token', { ...params, client_id: client.client_id, client_secret: secret });
      expect(right.statusCode).toBe(200);
    }
  });
});

describe('POST /oauth/revoke (RFC 7009)', () => {
  it('always answers 200; revoking a refresh token ends the grant', async () => {
    const { app, rt } = await setup();
    const { clientId, tokens } = await connectedClient(app, 'owner@example.com');
    expect((await form(app, '/oauth/revoke', { token: 'not-a-real-token-value-at-all-000000000', client_id: clientId })).statusCode).toBe(200);
    expect((await form(app, '/oauth/revoke', { token: tokens.refresh_token, client_id: 'someone-else' })).statusCode).toBe(200);
    expect(verifyBearer(rt.store, `Bearer ${tokens.access_token}`, rt.now()).ok).toBe(true);
    const res = await form(app, '/oauth/revoke', { token: tokens.refresh_token, token_type_hint: 'refresh_token', client_id: clientId });
    expect(res.statusCode).toBe(200);
    expect(verifyBearer(rt.store, `Bearer ${tokens.access_token}`, rt.now()).ok).toBe(false);
    expect(grantRevoked(rt)).toBe(true);
  });
});
