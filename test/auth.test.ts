import { describe, expect, it } from 'vitest';
import { hashPassword, passwordProblem, verifyPassword } from '../src/auth/passwords.js';
import { LoginLimiter } from '../src/auth/login-limit.js';
import { issueInvite, setUserActive } from '../src/auth/users.js';
import { addUser, browser, PASSWORD, signedIn, testApp } from './helpers/app.js';
import { freshApp, OWNER } from './helpers/fresh-app.js';

describe('passwords', () => {
  it('hashes with scrypt and verifies in constant time', async () => {
    const hash = await hashPassword('correct horse battery');
    expect(hash).toMatch(/^scrypt\$32768\$8\$1\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/);
    expect(await verifyPassword('correct horse battery', hash)).toBe(true);
    expect(await verifyPassword('wrong horse battery', hash)).toBe(false);
    expect(await verifyPassword('anything', 'not-a-hash')).toBe(false);
  });

  it('refuses short passwords and the email as password', () => {
    expect(passwordProblem('short', 'a@example.com')).toMatch(/10 characters/);
    expect(passwordProblem('meera@example.com', 'Meera@example.com')).toMatch(/email/);
    expect(passwordProblem('a-good-long-password', 'a@example.com')).toBeNull();
  });
});

describe('sign-in and sessions', () => {
  it('signs in with a session cookie (HttpOnly, SameSite=Lax, Secure on https) and signs out', async () => {
    const { app, rt } = testApp();
    await addUser(rt, 'owner@example.com', 'owner');
    const b = await browser(app);
    const login = await b.post('/api/auth/login', { email: 'owner@example.com', password: PASSWORD });
    expect(login.statusCode).toBe(200);
    const setCookie = String(login.headers['set-cookie']);
    expect(setCookie).toMatch(/ea_session=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=2592000; Secure/);
    const info = login.json() as { user: { email: string; role: string }; csrfToken: string };
    expect(info.user).toMatchObject({ email: 'owner@example.com', role: 'owner' });
    expect((await b.get('/api/updates')).statusCode).toBe(200);

    const out = await b.post('/api/auth/logout');
    expect(out.statusCode).toBe(200);
    expect((out.json() as { user: unknown }).user).toBeNull();
    expect((await b.get('/api/updates')).statusCode).toBe(401);
  });

  it('answers the same for an unknown email and a wrong password', async () => {
    const { app, rt } = testApp();
    await addUser(rt, 'owner@example.com', 'owner');
    const b = await browser(app);
    const unknown = await b.post('/api/auth/login', { email: 'nobody@example.com', password: PASSWORD });
    const wrong = await b.post('/api/auth/login', { email: 'owner@example.com', password: 'not-the-password' });
    expect(unknown.statusCode).toBe(400);
    expect(wrong.statusCode).toBe(400);
    expect(unknown.json()).toEqual(wrong.json());
    expect((wrong.json() as { error: { message: string } }).error.message).toBe('That email and password do not match.');
  });

  it('limits failed sign-ins with 429 and Retry-After', async () => {
    const { app, rt } = testApp();
    await addUser(rt, 'owner@example.com', 'owner');
    const b = await browser(app);
    const codes: number[] = [];
    for (let i = 0; i < 6; i += 1) codes.push((await b.post('/api/auth/login', { email: 'owner@example.com', password: 'wrong-password!' })).statusCode);
    expect(codes).toEqual([400, 400, 400, 400, 400, 429]);
    const limited = await b.post('/api/auth/login', { email: 'owner@example.com', password: PASSWORD });
    expect(limited.statusCode).toBe(429);
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
  });
});

describe('sign-in limit', () => {
  it('counts parallel wrong passwords before checking them, so at most 5 are checked', async () => {
    const { app, rt } = freshApp();
    await addUser(rt, 'owner@example.com', 'owner');
    const b = await browser(app);
    const tries = await Promise.all(
      Array.from({ length: 20 }, () =>
        app.inject({ method: 'POST', url: '/api/auth/login', headers: { cookie: b.cookie, 'content-type': 'application/json', 'x-csrf-token': b.csrf }, payload: JSON.stringify({ email: 'owner@example.com', password: 'a-wrong-password' }) }),
      ),
    );
    const codes = tries.map((t) => t.statusCode);
    expect(codes.filter((c) => c === 400).length).toBe(5);
    expect(codes.filter((c) => c === 429).length).toBe(15);
  });

  it('takes back the counted try after a good sign-in', () => {
    const limiter = new LoginLimiter(() => 0);
    for (let i = 0; i < 40; i += 1) {
      expect(limiter.attempt('1.2.3.4', `p${i}@example.com`).allowed).toBe(true);
      limiter.succeed('1.2.3.4', `p${i}@example.com`);
    }
    expect(limiter.attempt('1.2.3.4', 'p@example.com').allowed).toBe(true);
  });
});

describe('CSRF and JSON only', () => {
  it('refuses a missing or wrong CSRF token with 403 and a non-JSON body with 415', async () => {
    const { app, rt } = testApp();
    await addUser(rt, 'owner@example.com', 'owner');
    const b = await signedIn(app, 'owner@example.com');
    const noToken = await app.inject({ method: 'POST', url: '/api/updates/read', headers: { cookie: b.cookie, 'content-type': 'application/json' }, payload: '{"upToId":0}' });
    expect(noToken.statusCode).toBe(403);
    expect((noToken.json() as { error: { code: string } }).error.code).toBe('csrf_failed');
    const wrong = await app.inject({ method: 'POST', url: '/api/updates/read', headers: { cookie: b.cookie, 'content-type': 'application/json', 'x-csrf-token': 'x'.repeat(43) }, payload: '{"upToId":0}' });
    expect(wrong.statusCode).toBe(403);
    const form = await app.inject({ method: 'POST', url: '/api/updates/read', headers: { cookie: b.cookie, 'content-type': 'application/x-www-form-urlencoded', 'x-csrf-token': b.csrf }, payload: 'upToId=0' });
    expect(form.statusCode).toBe(415);
    expect((await b.post('/api/updates/read', { upToId: 0 })).statusCode).toBe(200);
  });

  it('applies the same rules when the /api path is percent-encoded', async () => {
    const { app } = freshApp();
    const owner = JSON.stringify(OWNER);
    for (const url of ['/%61pi/setup/owner', '/ap%69/setup/owner', '/%61pi/auth/login']) {
      const plain = await app.inject({ method: 'POST', url, headers: { 'content-type': 'text/plain' }, payload: owner });
      expect(plain.statusCode, url).toBe(415);
      expect(plain.headers['set-cookie'], url).toBeUndefined();
      const noToken = await app.inject({ method: 'POST', url, headers: { 'content-type': 'application/json' }, payload: owner });
      expect(noToken.statusCode, url).toBe(403);
    }
    expect((await app.inject({ method: 'GET', url: '/%61pi/nothing-here' })).statusCode).toBe(404);
  });

  it('tells browsers to use https only when the app has an https address', async () => {
    const { app } = testApp();
    expect((await app.inject({ method: 'GET', url: '/health' })).headers['strict-transport-security']).toBe('max-age=31536000');
    const { app: local } = freshApp();
    expect((await local.inject({ method: 'GET', url: '/health' })).headers['strict-transport-security']).toBeUndefined();
  });

  it('binds the pre-sign-in token to the pre-session cookie', async () => {
    const { app } = testApp();
    const b = await browser(app);
    expect(b.cookie).toMatch(/ea_pre=/);
    const res = await app.inject({ method: 'POST', url: '/api/auth/login', headers: { 'content-type': 'application/json', 'x-csrf-token': b.csrf }, payload: '{}' });
    expect(res.statusCode).toBe(403);
  });
});

describe('password change, invites and roles', () => {
  it('a password change ends the other sessions', async () => {
    const { app, rt } = testApp();
    await addUser(rt, 'owner@example.com', 'owner');
    const phone = await signedIn(app, 'owner@example.com');
    const laptop = await signedIn(app, 'owner@example.com');
    const res = await laptop.post('/api/auth/password', { currentPassword: PASSWORD, newPassword: 'a-brand-new-password' });
    expect(res.statusCode).toBe(200);
    expect((await laptop.get('/api/updates')).statusCode).toBe(200);
    expect((await phone.get('/api/updates')).statusCode).toBe(401);
  });

  it('switching a member off signs them out and revokes their Claude connections', async () => {
    const { app, rt } = testApp();
    const id = await addUser(rt, 'meera@example.com', 'approver', 'Meera');
    const b = await signedIn(app, 'meera@example.com');
    const now = new Date().toISOString();
    rt.store.db.prepare("INSERT INTO oauth_clients (id, auth_method, name, redirect_uris, created_at) VALUES ('c1', 'none', 'Claude', '[]', ?)").run(now);
    const grant = rt.store.db.prepare("INSERT INTO oauth_grants (client_id, user_id, scope, created_at) VALUES ('c1', ?, 'outreach', ?)").run(id, now);
    rt.store.db.prepare("INSERT INTO oauth_tokens (token_hash, grant_id, kind, expires_at, created_at) VALUES ('t1', ?, 'access', ?, ?)").run(grant.lastInsertRowid, now, now);
    setUserActive(rt.store, id, false);
    expect((await b.get('/api/updates')).statusCode).toBe(401);
    expect(rt.store.db.prepare('SELECT revoked_at FROM oauth_grants').get()).toMatchObject({ revoked_at: expect.any(String) });
    expect((rt.store.db.prepare('SELECT COUNT(*) AS n FROM oauth_tokens').get() as { n: number }).n).toBe(0);
    expect((await (await browser(app)).post('/api/auth/login', { email: 'meera@example.com', password: PASSWORD })).statusCode).toBe(400);
  });

  it('accepts an invite, sets the password and signs in', async () => {
    const { app, rt } = testApp();
    const id = await addUser(rt, 'meera@example.com', 'approver', 'Meera');
    rt.store.db.prepare('UPDATE users SET password_hash = NULL WHERE id = ?').run(id);
    const { token } = issueInvite(rt.store, id);
    const b = await browser(app);
    const info = await b.get(`/api/auth/invite/${token}`);
    expect(info.statusCode).toBe(200);
    expect(info.json()).toMatchObject({ email: 'meera@example.com', role: 'approver' });
    const accepted = await b.post('/api/auth/invite/accept', { token, password: 'meera-new-password' });
    expect(accepted.statusCode).toBe(200);
    expect((accepted.json() as { user: { name: string } }).user.name).toBe('Meera');
    expect((await b.get(`/api/auth/invite/${token}`)).statusCode).toBe(410);
  });

  it('gives 401 before sign-in and 403 to a role that is too low', async () => {
    const { app, rt } = testApp();
    await addUser(rt, 'viewer@example.com', 'viewer', 'Vik');
    // POST /api/inbox/check-now is an approver route (the inbox plugin registers it).
    const anon = await app.inject({ method: 'GET', url: '/api/updates' });
    expect(anon.statusCode).toBe(401);
    expect((anon.json() as { error: { code: string } }).error.code).toBe('not_signed_in');
    const viewer = await signedIn(app, 'viewer@example.com');
    expect((await viewer.get('/api/updates')).statusCode).toBe(200);
    const res = await viewer.post('/api/inbox/check-now');
    expect(res.statusCode).toBe(403);
    expect((res.json() as { error: { code: string } }).error.code).toBe('forbidden');
  });
});
