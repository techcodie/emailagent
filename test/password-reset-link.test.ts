import { describe, expect, it, vi } from 'vitest';
import { addUser, browser, PASSWORD, signedIn, testApp } from './helpers/app.js';

/** The reset link from the last email the memory transport got. */
function linkToken(text: string): string {
  const match = /\/welcome\/([A-Za-z0-9_-]+)/.exec(text);
  if (!match?.[1]) throw new Error('no reset link in the email');
  return match[1];
}

describe('forgotten password: email me a reset link', () => {
  it('emails a one-hour link that sets a new password, signs in and ends the other sessions', async () => {
    const { app, rt, transport } = testApp();
    await addUser(rt, 'owner@example.com', 'owner', 'Anil');
    const phone = await signedIn(app, 'owner@example.com');
    const b = await browser(app);
    const asked = await b.post('/api/auth/reset-request', { email: ' Owner@Example.com ' });
    expect(asked.statusCode).toBe(200);
    expect(asked.json()).toEqual({ ok: true });
    await vi.waitFor(() => expect(transport.sent).toHaveLength(1));
    const mail = transport.sent[0];
    expect(mail?.to).toBe('owner@example.com');
    expect(mail?.subject).toContain('Reset your password');
    const token = linkToken(String(mail?.text));

    const info = await b.get(`/api/auth/invite/${token}`);
    expect(info.statusCode).toBe(200);
    expect(info.json()).toMatchObject({ email: 'owner@example.com', reset: true });
    const minutesLeft = (Date.parse((info.json() as { expiresAt: string }).expiresAt) - Date.now()) / 60_000;
    expect(minutesLeft).toBeGreaterThan(55);
    expect(minutesLeft).toBeLessThanOrEqual(60);

    const accepted = await b.post('/api/auth/invite/accept', { token, password: 'a-fresh-new-password' });
    expect(accepted.statusCode).toBe(200);
    expect((accepted.json() as { user: { email: string } }).user.email).toBe('owner@example.com');
    expect((await b.get('/api/updates')).statusCode).toBe(200);
    expect((await phone.get('/api/updates')).statusCode).toBe(401);
    // Single use, and the old password no longer works.
    expect((await b.get(`/api/auth/invite/${token}`)).statusCode).toBe(410);
    const old = await (await browser(app)).post('/api/auth/login', { email: 'owner@example.com', password: PASSWORD });
    expect(old.statusCode).toBe(400);
    const fresh = await (await browser(app)).post('/api/auth/login', { email: 'owner@example.com', password: 'a-fresh-new-password' });
    expect(fresh.statusCode).toBe(200);
  });

  it('gives the same answer for an unknown address, a switched-off member and an unaccepted invite, and sends nothing', async () => {
    const { app, rt, transport } = testApp();
    const off = await addUser(rt, 'off@example.com', 'viewer', 'Off');
    rt.store.db.prepare('UPDATE users SET active = 0 WHERE id = ?').run(off);
    const invited = await addUser(rt, 'new@example.com', 'approver', 'New');
    rt.store.db.prepare('UPDATE users SET password_hash = NULL WHERE id = ?').run(invited);
    const b = await browser(app);
    for (const email of ['nobody@example.com', 'off@example.com', 'new@example.com']) {
      const res = await b.post('/api/auth/reset-request', { email });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ ok: true });
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(transport.sent).toHaveLength(0);
  });

  it('a new request replaces the old link, and requests are rate limited', async () => {
    const { app, rt, transport } = testApp();
    await addUser(rt, 'owner@example.com', 'owner');
    const b = await browser(app);
    await b.post('/api/auth/reset-request', { email: 'owner@example.com' });
    await b.post('/api/auth/reset-request', { email: 'owner@example.com' });
    await vi.waitFor(() => expect(transport.sent).toHaveLength(2));
    const first = linkToken(String(transport.sent[0]?.text));
    const second = linkToken(String(transport.sent[1]?.text));
    expect((await b.get(`/api/auth/invite/${first}`)).statusCode).toBe(410);
    expect((await b.get(`/api/auth/invite/${second}`)).statusCode).toBe(200);
    const codes: number[] = [];
    for (let i = 0; i < 5; i++) codes.push((await b.post('/api/auth/reset-request', { email: 'owner@example.com' })).statusCode);
    expect(codes).toContain(429);
  });
});
