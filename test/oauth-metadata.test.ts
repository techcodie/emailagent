import { beforeAll, describe, expect, it } from 'vitest';
import { BASE, oauthApp, RESOURCE } from './helpers/oauth.js';

beforeAll(() => {
  process.env.OUTREACH_SILENT = '1';
});

describe('OAuth discovery documents', () => {
  it('describes /mcp as a protected resource (RFC 9728) at both addresses, readable from anywhere', async () => {
    const { app } = oauthApp();
    for (const url of ['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp']) {
      const res = await app.inject({ method: 'GET', url });
      expect(res.statusCode).toBe(200);
      expect(res.headers['access-control-allow-origin']).toBe('*');
      expect(res.headers['access-control-allow-credentials']).toBeUndefined();
      expect(res.json()).toEqual({
        resource: RESOURCE,
        authorization_servers: [BASE],
        scopes_supported: ['outreach'],
        bearer_methods_supported: ['header'],
        resource_name: 'Example Platform outreach',
      });
    }
  });

  it('lists the authorization server endpoints (RFC 8414) with S256 only', async () => {
    const { app } = oauthApp();
    const res = await app.inject({ method: 'GET', url: '/.well-known/oauth-authorization-server' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      issuer: BASE,
      authorization_endpoint: `${BASE}/oauth/authorize`,
      token_endpoint: `${BASE}/oauth/token`,
      registration_endpoint: `${BASE}/oauth/register`,
      revocation_endpoint: `${BASE}/oauth/revoke`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
      scopes_supported: ['outreach'],
      authorization_response_iss_parameter_supported: true,
    });
  });

  it('answers CORS preflight on the token endpoint and is never taken over by the app', async () => {
    const { app } = oauthApp();
    const pre = await app.inject({ method: 'OPTIONS', url: '/oauth/token', headers: { origin: 'https://claude.example.net', 'access-control-request-method': 'POST' } });
    expect(pre.statusCode).toBe(204);
    expect(pre.headers['access-control-allow-origin']).toBe('*');
    const missing = await app.inject({ method: 'GET', url: '/.well-known/nothing-here', headers: { accept: 'text/html' } });
    expect(missing.statusCode).toBe(404);
  });

  it('uses the origin of PUBLIC_BASE_URL as the issuer', async () => {
    const { app } = oauthApp({ PUBLIC_BASE_URL: 'https://outreach.example.org' });
    const res = await app.inject({ method: 'GET', url: '/.well-known/oauth-protected-resource/mcp' });
    expect(res.json()).toMatchObject({ resource: 'https://outreach.example.org/mcp', authorization_servers: ['https://outreach.example.org'] });
  });
});
