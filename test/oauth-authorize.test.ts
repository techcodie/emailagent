import { beforeAll, describe, expect, it } from 'vitest';
import { addUser, browser, signedIn } from './helpers/app.js';
import { authorizeUrl, BASE, consent, oauthApp, pkce, REDIRECT, registerClient } from './helpers/oauth.js';

beforeAll(() => {
  process.env.OUTREACH_SILENT = '1';
});

describe('GET /oauth/authorize', () => {
  it('shows a page and never redirects for an unknown client or a return address that was not registered', async () => {
    const { app } = oauthApp();
    const { client_id } = await registerClient(app);
    const { challenge } = pkce();
    const unknown = await app.inject({ method: 'GET', url: authorizeUrl('no-such-client', challenge) });
    expect(unknown.statusCode).toBe(400);
    expect(unknown.headers.location).toBeUndefined();
    expect(unknown.headers['content-type']).toMatch(/text\/html/);
    for (const uri of [`${REDIRECT}/`, 'https://evil.example.com/cb', REDIRECT.toUpperCase()]) {
      const res = await app.inject({ method: 'GET', url: authorizeUrl(client_id, challenge, { redirect_uri: uri }) });
      expect(res.statusCode).toBe(400);
      expect(res.headers.location).toBeUndefined();
    }
  });

  it('sends other problems back to the client with error, state and iss', async () => {
    const { app } = oauthApp();
    const { client_id } = await registerClient(app);
    const { challenge } = pkce();
    const cases: Array<[Record<string, string>, string]> = [
      [{ code_challenge_method: 'plain' }, 'invalid_request'],
      [{ code_challenge: 'short' }, 'invalid_request'],
      [{ response_type: 'token' }, 'unsupported_response_type'],
      [{ scope: 'admin' }, 'invalid_scope'],
      [{ scope: 'outreach admin' }, 'invalid_scope'],
      [{ resource: 'https://other.example.com/mcp' }, 'invalid_target'],
    ];
    for (const [extra, error] of cases) {
      const res = await app.inject({ method: 'GET', url: authorizeUrl(client_id, challenge, extra) });
      expect(res.statusCode).toBe(302);
      const back = new URL(String(res.headers.location));
      expect(`${back.origin}${back.pathname}`).toBe(REDIRECT);
      expect(back.searchParams.get('error')).toBe(error);
      expect(back.searchParams.get('state')).toBe('state-123');
      expect(back.searchParams.get('iss')).toBe(BASE);
    }
  });

  it('parks a valid request and sends the browser to the consent page', async () => {
    const { app, rt } = oauthApp();
    await addUser(rt, 'owner@example.com', 'owner', 'Anil');
    const { client_id } = await registerClient(app, { client_name: '<b>Claude</b>' });
    const { challenge } = pkce();
    const offline = await app.inject({ method: 'GET', url: authorizeUrl(client_id, challenge, { scope: 'outreach offline_access' }) });
    expect(new URL(String(offline.headers.location), BASE).pathname).toBe('/connect/allow');
    const res = await app.inject({ method: 'GET', url: authorizeUrl(client_id, challenge, { scope: '' }) });
    expect(res.statusCode).toBe(302);
    const location = new URL(String(res.headers.location), BASE);
    expect(location.pathname).toBe('/connect/allow');
    const id = location.searchParams.get('request') ?? '';

    const anon = await browser(app);
    expect((await anon.get(`/api/oauth/requests/${id}`)).statusCode).toBe(401);

    const b = await signedIn(app, 'owner@example.com');
    const view = await b.get(`/api/oauth/requests/${id}`);
    expect(view.statusCode).toBe(200);
    expect(view.json()).toMatchObject({ requestId: id, clientName: '<b>Claude</b>', redirectHost: 'claude.example.net', userName: 'Anil' });
    expect((view.json() as { abilities: string[] }).abilities.length).toBeGreaterThan(3);
  });

  it("promises a viewer's connection only reading", async () => {
    const { app, rt } = oauthApp();
    await addUser(rt, 'viewer@example.com', 'viewer', 'Ravi');
    const { client_id } = await registerClient(app);
    const res = await app.inject({ method: 'GET', url: authorizeUrl(client_id, pkce().challenge) });
    const id = new URL(String(res.headers.location), BASE).searchParams.get('request') ?? '';
    const b = await signedIn(app, 'viewer@example.com');
    const view = await b.get(`/api/oauth/requests/${id}`);
    expect(view.statusCode).toBe(200);
    expect((view.json() as { abilities: string[] }).abilities).toEqual(['Read your updates, inbox, weekly emails and contacts']);
  });

  it('lets a request expire after ten minutes', async () => {
    const { app, rt, clock } = oauthApp();
    await addUser(rt, 'owner@example.com', 'owner');
    const { client_id } = await registerClient(app);
    const res = await app.inject({ method: 'GET', url: authorizeUrl(client_id, pkce().challenge) });
    const id = new URL(String(res.headers.location), BASE).searchParams.get('request') ?? '';
    clock.advance(11 * 60_000);
    const b = await signedIn(app, 'owner@example.com');
    const view = await b.get(`/api/oauth/requests/${id}`);
    expect(view.statusCode).toBe(410);
    expect((await b.post(`/api/oauth/requests/${id}/decision`, { allow: true })).statusCode).toBe(410);
  });

  it("answers Don't allow with access_denied, and Allow with a code once", async () => {
    const { app, rt } = oauthApp();
    await addUser(rt, 'owner@example.com', 'owner', 'Anil');
    const { client_id } = await registerClient(app);
    const b = await signedIn(app, 'owner@example.com');
    const denied = await consent(app, b, client_id, pkce().challenge, false);
    expect(denied.searchParams.get('error')).toBe('access_denied');
    expect(denied.searchParams.get('state')).toBe('state-123');
    expect(denied.searchParams.get('code')).toBeNull();

    const allowed = await consent(app, b, client_id, pkce().challenge, true);
    expect(allowed.searchParams.get('code')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(allowed.searchParams.get('state')).toBe('state-123');
    expect(allowed.searchParams.get('iss')).toBe(BASE);
    const audit = rt.store.db.prepare("SELECT actor FROM audit_log WHERE action = 'oauth.grant'").all() as Array<{ actor: string }>;
    expect(audit).toEqual([{ actor: 'app (Anil)' }]);
    const update = rt.store.db.prepare("SELECT title FROM updates WHERE kind = 'claude.connected'").get() as { title: string } | undefined;
    expect(update?.title).toMatch(/Claude connected/);
  });
});
