import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AuthUser } from '../src/auth/types.js';
import { InboxError, checkMailboxNow, listThreads, resetReplyRateLimits, sendReply, setMailboxFactory, threadDoNotEmail } from '../src/inbox/service.js';
import { replySubject } from '../src/inbox/send.js';
import { CAMPAIGN_MESSAGE_ID, inboxSetup, rawReply } from './helpers/inbox.js';

beforeAll(() => {
  process.env.OUTREACH_SILENT = '1';
});
beforeEach(() => resetReplyRateLimits());
afterEach(() => setMailboxFactory(null));

const anil: AuthUser = { id: 1, name: 'Anil Sharma', email: 'anil@example.com', role: 'approver' };

async function withReply(env: Record<string, string> = {}) {
  const s = inboxSetup({ env });
  s.mailbox.deliver(rawReply({ text: 'Sounds good, tell me more', messageId: 'meera-1@example.net' }));
  await checkMailboxNow(s.rt);
  const threadId = listThreads(s.rt, { filter: 'all' }).items[0]?.id ?? 0;
  return { ...s, threadId };
}

/** The Sent copy is saved after the answer returns; wait for it (or give up after a second). */
async function settled(check: () => boolean): Promise<void> {
  for (let i = 0; i < 50 && !check(); i += 1) await new Promise((resolve) => setTimeout(resolve, 20));
}
const flush = () => new Promise((resolve) => setTimeout(resolve, 100));

describe('sending a reply', () => {
  it('offline, with emails kept as files: a reply becomes a thread and Send writes a threaded .eml', async () => {
    const s = inboxSetup({ fileTransport: true });
    s.mailbox.deliver(rawReply({ text: 'Sounds good, tell me more', messageId: 'meera-file@example.net' }));
    await checkMailboxNow(s.rt);
    const item = listThreads(s.rt, { filter: 'needs_reply' }).items[0];
    expect(item).toMatchObject({ label: 'interested', summary: 'Sounds interested and may want to know more.' });
    const detail = await sendReply(s.rt, item?.id ?? 0, 'Happy to show you round.', { user: anil, via: 'app' });
    expect(detail.messages.at(-1)?.direction).toBe('out');
    const dir = s.rt.cfg.mail.outboxDir;
    const files = readdirSync(dir).filter((f) => f.endsWith('.eml'));
    expect(files).toHaveLength(1);
    const eml = readFileSync(join(dir, files[0] ?? ''), 'utf8');
    expect(eml).toMatch(/^In-Reply-To: <meera-file@example\.net>/m);
    expect(eml).toMatch(new RegExp(`^References: <${CAMPAIGN_MESSAGE_ID.replace(/\./g, '\\.')}> <meera-file@example\\.net>`, 'm'));
    expect(eml).toMatch(/^Message-ID: <[0-9a-f-]{36}@mail\.example\.com>/m);
    expect(eml).toMatch(/^Subject: Re: Find any fabric in seconds/m);
    expect(eml).toMatch(/^To: meera@example\.net/m);
  });

  it('threads the reply: Message-ID, In-Reply-To and References, and Re: once', async () => {
    const { rt, transport, threadId } = await withReply();
    const detail = await sendReply(rt, threadId, 'Happy to share more. The library has 1,200 swatches.', { user: anil, via: 'app' });
    const sent = transport.sent[0];
    expect(sent?.to).toBe('meera@example.net');
    expect(sent?.subject).toBe('Re: Find any fabric in seconds');
    expect(sent?.headers['In-Reply-To']).toBe('<meera-1@example.net>');
    expect(sent?.headers.References).toBe(`<${CAMPAIGN_MESSAGE_ID}> <meera-1@example.net>`);
    expect(sent?.headers['Message-ID']).toMatch(/^<[0-9a-f-]{36}@mail\.example\.com>$/);
    expect(sent?.text).toMatch(/^Hi Meera,\n\nHappy to share more/);
    expect(sent?.text).toMatch(/Best wishes,\nAnil\nExample Platform$/);
    expect(sent?.html).not.toMatch(/<img|utm_/);
    expect(detail.messages[detail.messages.length - 1]).toMatchObject({ direction: 'out', kind: 'reply', sentBy: 'Anil Sharma' });
    expect(detail.thread.needsReply).toBe(false);
    const audit = rt.store.auditLog({ limit: 5 }).find((a) => a.action === 'reply.sent');
    expect(audit?.actor).toBe('app (Anil Sharma)');
    expect(replySubject('Re: Hello')).toBe('Re: Hello');
    expect(replySubject('RE:Hello')).toBe('RE:Hello');
  });

  it('refuses a contact on Do not email', async () => {
    const { rt, transport, threadId } = await withReply();
    threadDoNotEmail(rt, threadId, 'Asked on the phone', 'app (Anil)');
    await expect(sendReply(rt, threadId, 'Hello again', { user: anil, via: 'app' })).rejects.toMatchObject({ code: 'do_not_email' });
    expect(transport.sent).toHaveLength(0);
    expect(rt.store.isSuppressed('meera@example.net')).toBe(true);
  });

  it('refuses an empty answer and a missing thread', async () => {
    const { rt, threadId } = await withReply();
    await expect(sendReply(rt, threadId, '   ', { user: anil, via: 'app' })).rejects.toBeInstanceOf(InboxError);
    await expect(sendReply(rt, 9999, 'Hi', { user: anil, via: 'app' })).rejects.toMatchObject({ code: 'not_found' });
  });

  it('limits replies from a connected Claude to 10 an hour', async () => {
    const { rt, threadId } = await withReply();
    for (let i = 0; i < 10; i += 1) await sendReply(rt, threadId, `Answer ${i}`, { user: anil, via: 'claude' });
    await expect(sendReply(rt, threadId, 'One more', { user: anil, via: 'claude' })).rejects.toMatchObject({ code: 'rate_limited' });
    await expect(sendReply(rt, threadId, 'From the app', { user: anil, via: 'app' })).resolves.toBeTruthy();
  });

  it('saves a copy in the Sent folder, except for Gmail and in file mode', async () => {
    const smtp = { MAIL_TRANSPORT: 'smtp', SMTP_URL: 'smtps://user:made-up-password@smtp.example.com:465' };
    const zoho = await withReply({ ...smtp, IMAP_HOST: 'imap.zoho.in' });
    await sendReply(zoho.rt, zoho.threadId, 'Thanks!', { user: anil, via: 'app' });
    await settled(() => zoho.mailbox.sent.length > 0);
    expect(zoho.mailbox.sent).toHaveLength(1);
    const raw = zoho.mailbox.sent[0]?.toString('utf8') ?? '';
    expect(raw).toMatch(/In-Reply-To: <meera-1@example\.net>/);
    expect(raw).toMatch(/Subject: Re: Find any fabric in seconds/);

    const gmail = await withReply({ ...smtp, IMAP_HOST: 'imap.gmail.com' });
    await sendReply(gmail.rt, gmail.threadId, 'Thanks!', { user: anil, via: 'app' });
    await flush();
    expect(gmail.mailbox.sent).toHaveLength(0);

    const file = await withReply();
    await sendReply(file.rt, file.threadId, 'Thanks!', { user: anil, via: 'app' });
    await flush();
    expect(file.mailbox.sent).toHaveLength(0);
  });
});
