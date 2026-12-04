import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { checkMailboxNow, listThreads, resetReplyRateLimits, setMailboxFactory } from '../src/inbox/service.js';
import { addUser, browser, signedIn } from './helpers/app.js';
import { inboxSetup, rawReply } from './helpers/inbox.js';

beforeAll(() => {
  process.env.OUTREACH_SILENT = '1';
});
afterEach(() => {
  setMailboxFactory(null);
  resetReplyRateLimits();
});

async function setUp() {
  const s = inboxSetup();
  await addUser(s.rt, 'owner@example.com', 'owner', 'Anil');
  await addUser(s.rt, 'viewer@example.com', 'viewer', 'Vik');
  s.mailbox.deliver(
    rawReply({ text: 'Sounds good, tell me more', html: '<p>Sounds good</p><img src="https://track.example/p.gif"><script>alert(1)</script>' }),
  );
  await checkMailboxNow(s.rt);
  const threadId = listThreads(s.rt, { filter: 'all' }).items[0]?.id ?? 0;
  return { ...s, threadId };
}

describe('inbox API', () => {
  it('needs a session, and a viewer can read but not answer', async () => {
    const { app, threadId } = await setUp();
    const anon = await browser(app);
    expect((await anon.get('/api/inbox')).statusCode).toBe(401);
    const viewer = await signedIn(app, 'viewer@example.com');
    const list = await viewer.get('/api/inbox?filter=all');
    expect(list.statusCode).toBe(200);
    expect(list.json()).toMatchObject({ counts: { all: 1 }, items: [{ id: threadId, label: 'interested' }] });
    expect((await viewer.get(`/api/inbox/threads/${threadId}`)).statusCode).toBe(200);
    expect((await viewer.post(`/api/inbox/threads/${threadId}/send`, { text: 'Hi' })).statusCode).toBe(403);
    expect((await viewer.post(`/api/inbox/threads/${threadId}/done`, { done: true })).statusCode).toBe(403);
  });

  it('checks the CSRF token on every change', async () => {
    const { app, threadId } = await setUp();
    const owner = await signedIn(app, 'owner@example.com');
    const res = await app.inject({
      method: 'POST',
      url: `/api/inbox/threads/${threadId}/done`,
      headers: { cookie: owner.cookie, 'content-type': 'application/json', 'x-csrf-token': 'wrong' },
      payload: JSON.stringify({ done: true }),
    });
    expect(res.statusCode).toBe(403);
  });

  it('an approver saves a draft, sends, marks done and adds to Do not email', async () => {
    const { app, threadId, transport } = await setUp();
    const owner = await signedIn(app, 'owner@example.com');
    const draft = await owner.post(`/api/inbox/threads/${threadId}/draft`, { text: 'My own words.' }, 'PUT');
    expect(draft.json()).toMatchObject({ suggestion: { text: 'My own words.', by: 'person' } });
    const sent = await owner.post(`/api/inbox/threads/${threadId}/send`, { text: 'My own words.' });
    expect(sent.statusCode).toBe(200);
    expect(transport.sent).toHaveLength(1);
    const done = await owner.post(`/api/inbox/threads/${threadId}/done`, { done: true });
    expect(done.json()).toMatchObject({ thread: { done: true } });
    const dne = await owner.post(`/api/inbox/threads/${threadId}/do-not-email`, { note: 'Asked on the phone' });
    expect(dne.json()).toMatchObject({ canSend: false, thread: { doNotEmail: true } });
    const again = await owner.post(`/api/inbox/threads/${threadId}/send`, { text: 'Hello?' });
    expect(again.statusCode).toBe(409);
    expect((await owner.get('/api/inbox/threads/99999')).statusCode).toBe(404);
  });

  it('serves message HTML for a sandboxed frame, with images only on request', async () => {
    const { app, threadId } = await setUp();
    const viewer = await signedIn(app, 'viewer@example.com');
    const detail = (await viewer.get(`/api/inbox/threads/${threadId}`)).json() as { messages: Array<{ htmlUrl: string | null; hasRemoteImages: boolean }> };
    const incoming = detail.messages.find((m) => m.htmlUrl);
    expect(incoming?.hasRemoteImages).toBe(true);
    const html = await viewer.get(incoming?.htmlUrl ?? '');
    expect(html.statusCode).toBe(200);
    expect(html.headers['content-type']).toMatch(/text\/html/);
    expect(html.headers['content-security-policy']).toBe("sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'self'");
    expect(html.headers['x-frame-options']).toBe('SAMEORIGIN');
    expect(html.body).not.toContain('<script');
    const withImages = await viewer.get(`${incoming?.htmlUrl}?images=1`);
    expect(withImages.headers['content-security-policy']).toContain('img-src data: https:');
    const anon = await browser(app);
    expect((await anon.get(incoming?.htmlUrl ?? '')).statusCode).toBe(401);
  });

  it('reports the mailbox status and checks now', async () => {
    const { app, mailbox } = await setUp();
    const owner = await signedIn(app, 'owner@example.com');
    expect((await owner.get('/api/inbox/status')).json()).toMatchObject({ mode: 'imap', connected: true });
    mailbox.deliver(rawReply({ from: 'Ravi Kumar <ravi@example.org>', inReplyTo: 'weekly-1-ravi@mail.example.com', text: 'Can we schedule a call?' }));
    const check = await owner.post('/api/inbox/check-now', {});
    expect(check.json()).toMatchObject({ newMessages: 1, newThreads: 1 });
    const test = await owner.post('/api/inbox/test-connection', {});
    expect(test.json()).toMatchObject({ ok: true });
  });
});
