import { describe, expect, it, vi } from 'vitest';
import { ApiError, buildRequestPath, createApiClient, queryString } from '../ui/lib/api.js';
import { brandPalette, contrast, DARK_SURFACE, LIGHT_SURFACE, mixOver, parseHex } from '../ui/lib/colour.js';
import { badgeCount, formatDate, formatDateTime, formatNumber, formatPercent, formatRelative, formatRupees, initials, shortenLinks } from '../ui/lib/format.js';
import { fillPattern, matchPattern, matchRoute, safeNextPath } from '../ui/lib/route-match.js';

describe('route matching', () => {
  const patterns = ['/', '/inbox', '/inbox/:threadId', '/contacts', '/contacts/import', '/contacts/:id', '/settings/:section', '/connect/allow'] as const;

  it('matches fixed paths and fills parameters', () => {
    expect(matchRoute(patterns, '/')).toEqual({ pattern: '/', params: {} });
    expect(matchRoute(patterns, '/inbox/42')).toEqual({ pattern: '/inbox/:threadId', params: { threadId: '42' } });
    expect(matchRoute(patterns, '/settings/connected-apps')?.params).toEqual({ section: 'connected-apps' });
  });

  it('prefers a fixed path listed before a parameter', () => {
    expect(matchRoute(patterns, '/contacts/import')?.pattern).toBe('/contacts/import');
    expect(matchRoute(patterns, '/contacts/7')?.pattern).toBe('/contacts/:id');
  });

  it('ignores trailing slashes and query strings, decodes parameters, and refuses unknown paths', () => {
    expect(matchPattern('/inbox/:threadId', '/inbox/5/')).toEqual({ threadId: '5' });
    expect(matchPattern('/connect/allow', '/connect/allow?request=abc')).toEqual({});
    expect(matchPattern('/contacts/:id', '/contacts/a%20b')).toEqual({ id: 'a b' });
    expect(matchPattern('/contacts/:id', '/contacts/%E0%A4')).toBeNull();
    expect(matchRoute(patterns, '/nowhere')).toBeNull();
    expect(matchRoute(patterns, '/inbox/1/2')).toBeNull();
  });

  it('builds paths from patterns and refuses a missing parameter', () => {
    expect(fillPattern('/emails/:id/recipients', { id: 12 })).toBe('/emails/12/recipients');
    expect(fillPattern('/welcome/:token', { token: 'a/b' })).toBe('/welcome/a%2Fb');
    expect(() => fillPattern('/emails/:id', {})).toThrow(/id/);
  });

  it('only allows same-site paths after sign-in', () => {
    expect(safeNextPath('/inbox/3')).toBe('/inbox/3');
    expect(safeNextPath('/connect/allow?request=x')).toBe('/connect/allow?request=x');
    expect(safeNextPath('https://evil.example.com')).toBe('/');
    expect(safeNextPath('//evil.example.com')).toBe('/');
    expect(safeNextPath('/\\evil.example.com')).toBe('/');
    expect(safeNextPath('/login?next=/x')).toBe('/');
    expect(safeNextPath(null)).toBe('/');
  });
});

describe('api client', () => {
  it('builds method and path with parameters and a query string', () => {
    expect(buildRequestPath('GET /api/emails/:id', { params: { id: 3 } })).toEqual(['GET', '/api/emails/3']);
    expect(buildRequestPath('GET /api/updates', { query: { limit: 3, unread: '1' } })).toEqual(['GET', '/api/updates?limit=3&unread=1']);
    expect(queryString({ q: '', a: undefined, b: null, c: 0 })).toBe('?c=0');
  });

  function fakeFetch(status: number, body: unknown) {
    return vi.fn(async (_input: string | URL | Request, _init?: RequestInit) => new Response(body === undefined ? '' : JSON.stringify(body), { status }));
  }

  it('sends JSON with the CSRF token on state-changing requests', async () => {
    const fetchFn = fakeFetch(200, { unread: 0 });
    const call = createApiClient({ fetch: fetchFn, csrfToken: () => 'token-123' });
    await expect(call('POST /api/updates/read', { body: { upToId: 9 } })).resolves.toEqual({ unread: 0 });
    const [url, init] = fetchFn.mock.calls[0] ?? [];
    expect(url).toBe('/api/updates/read');
    expect(init?.method).toBe('POST');
    const headers = init?.headers as Record<string, string>;
    expect(headers['X-CSRF-Token']).toBe('token-123');
    expect(headers['Content-Type']).toBe('application/json');
    expect(init?.body).toBe(JSON.stringify({ upToId: 9 }));
    expect(init?.credentials).toBe('same-origin');
  });

  it('sends no token and no body on GET', async () => {
    const fetchFn = fakeFetch(200, { items: [], nextBefore: null, unread: 0 });
    const call = createApiClient({ fetch: fetchFn, csrfToken: () => 'token-123' });
    await call('GET /api/updates', { query: { limit: 5 } });
    const [url, init] = fetchFn.mock.calls[0] ?? [];
    expect(url).toBe('/api/updates?limit=5');
    expect((init?.headers as Record<string, string>)['X-CSRF-Token']).toBeUndefined();
    expect(init?.body).toBeUndefined();
  });

  it('turns error answers into ApiError with code, message and fields', async () => {
    const call = createApiClient({
      fetch: fakeFetch(400, { error: { code: 'bad_request', message: 'Please check the form.', fields: { email: 'That is not an email address.' } } }),
      csrfToken: () => 't',
    });
    const err = await call('POST /api/auth/login', { body: { email: 'x', password: 'y' } }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 400, code: 'bad_request', message: 'Please check the form.', fields: { email: 'That is not an email address.' } });
  });

  it('calls the sign-in handler on not_signed_in, and explains answers without a JSON body', async () => {
    const onNotSignedIn = vi.fn();
    const call = createApiClient({ fetch: fakeFetch(401, { error: { code: 'not_signed_in', message: 'Please sign in.' } }), csrfToken: () => 't', onNotSignedIn });
    await expect(call('GET /api/overview')).rejects.toMatchObject({ code: 'not_signed_in' });
    expect(onNotSignedIn).toHaveBeenCalledOnce();

    const bare = createApiClient({ fetch: fakeFetch(502, undefined), csrfToken: () => 't' });
    await expect(bare('GET /api/overview')).rejects.toMatchObject({ status: 502, code: 'server_error' });
  });

  it('says plainly when the server cannot be reached', async () => {
    const call = createApiClient({ fetch: vi.fn(async () => Promise.reject(new TypeError('fetch failed'))), csrfToken: () => 't' });
    await expect(call('GET /api/session')).rejects.toMatchObject({ status: 0, message: expect.stringMatching(/internet connection/) });
  });
});

describe('format helpers', () => {
  it('groups digits the Indian way', () => {
    expect(formatNumber(123456)).toBe('1,23,456');
    expect(formatNumber(12345678)).toBe('1,23,45,678');
    expect(formatNumber(999)).toBe('999');
    expect(formatRupees(123456.4)).toBe('₹1,23,456');
    expect(formatRupees(12.5)).toBe('₹12.50');
  });

  it('formats percentages without needless decimals', () => {
    expect(formatPercent(0.0234)).toBe('2.3%');
    expect(formatPercent(0.5)).toBe('50%');
    expect(formatPercent(Number.NaN)).toBe('–');
  });

  it('shows dates in the company time zone', () => {
    const now = new Date('2026-12-05T06:00:00Z');
    // 05:30 UTC is 11:00 in India.
    expect(formatDateTime('2026-12-08T05:30:00Z', { timeZone: 'Asia/Kolkata', now })).toBe('Tue 8 Dec, 11:00');
    expect(formatDateTime('2026-12-08T05:30:00Z', { timeZone: 'Europe/London', now })).toBe('Tue 8 Dec, 05:30');
    expect(formatDateTime('2025-01-02T05:30:00Z', { timeZone: 'Asia/Kolkata', now })).toBe('Thu 2 Jan 2025, 11:00');
    expect(formatDate('2026-12-08T20:00:00Z', { timeZone: 'Asia/Kolkata', now })).toBe('Wed 9 Dec');
  });

  it('writes relative times in plain words', () => {
    const now = new Date('2026-12-05T12:00:00Z');
    const ago = (seconds: number) => new Date(now.getTime() - seconds * 1000).toISOString();
    expect(formatRelative(ago(10), now)).toBe('just now');
    expect(formatRelative(ago(60), now)).toBe('1 minute ago');
    expect(formatRelative(ago(5 * 60), now)).toBe('5 minutes ago');
    expect(formatRelative(ago(3 * 3600), now)).toBe('3 hours ago');
    expect(formatRelative(ago(26 * 3600), now)).toBe('yesterday');
    expect(formatRelative(ago(3 * 86400), now)).toBe('3 days ago');
    expect(formatRelative(ago(-2 * 3600), now)).toBe('in 2 hours');
    expect(formatRelative(ago(20 * 86400), now, { timeZone: 'Asia/Kolkata' })).toBe('Sun 15 Nov');
  });

  it('makes initials for avatars', () => {
    expect(initials('Meera Iyer')).toBe('MI');
    expect(initials('anil')).toBe('A');
    expect(initials('  Ravi  Kumar  Shah ')).toBe('RS');
    expect(initials('')).toBe('?');
  });
});

describe('brand colour', () => {
  const WHITE = '#FFFFFF';
  const cases = ['#5B4CDB', '#FFD700', '#00A86B', '#E91E63', '#B4236C', '#7F7F7F', '#111111', '#FFFFFF', 'not a colour'];

  it.each(cases)('picks AA colours for %s', (colour) => {
    const p = brandPalette(colour);
    expect(contrast(p.fill, p.onFill)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(p.strongLight, WHITE)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(p.strongLight, LIGHT_SURFACE)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(p.strongDark, DARK_SURFACE)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(p.strongDark, '#111114')).toBeGreaterThanOrEqual(4.5);
    // Brand text on the brand's own soft chip in the dark theme (the demo's pink once read 4.49:1).
    const rgb = parseHex(p.brand);
    if (rgb) expect(contrast(p.strongDark, mixOver(rgb, DARK_SURFACE, 0.22))).toBeGreaterThanOrEqual(4.5);
  });

  it('keeps a dark brand as it is with a white label, and puts dark text on a light one', () => {
    expect(brandPalette('#5B4CDB')).toMatchObject({ fill: '#5B4CDB', onFill: '#FFFFFF' });
    expect(brandPalette('#FFD700').onFill).toBe('#111111');
    expect(brandPalette('not a colour').brand).toBe('#5B4CDB');
  });
});

describe('badge counts and links in our own emails', () => {
  it('keeps the bell count small: 0 to 9 as they are, anything more as "9+"', () => {
    expect(badgeCount(0)).toBe('0');
    expect(badgeCount(3)).toBe('3');
    expect(badgeCount(9)).toBe('9');
    expect(badgeCount(10)).toBe('9+');
    expect(badgeCount(34)).toBe('9+');
  });

  it('shows a tracked address as the site it belongs to', () => {
    expect(shortenLinks('Open the fabric library: https://agent.example.com/c/token-xyz')).toBe('Open the fabric library: (link to agent.example.com)');
    expect(shortenLinks('See https://www.example.com/a?b=1 and http://x.test/y.')).toBe('See (link to example.com) and (link to x.test).');
    expect(shortenLinks('No links here.')).toBe('No links here.');
  });
});
