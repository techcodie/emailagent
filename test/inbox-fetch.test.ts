import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { MailboxError } from '../src/inbox/mailbox.js';
import { inboxFetchJob } from '../src/jobs/inbox-fetch.js';
import { checkMailboxNow, getThread, listThreads, mailboxStatus, setMailboxFactory } from '../src/inbox/service.js';
import { NOW, inboxSetup, rawReply } from './helpers/inbox.js';

beforeAll(() => {
  process.env.OUTREACH_SILENT = '1';
});
afterEach(() => setMailboxFactory(null));

const daysAgo = (n: number): Date => new Date(NOW.getTime() - n * 86_400_000);
const count = (rt: ReturnType<typeof inboxSetup>['rt'], sql: string): number => (rt.store.db.prepare(sql).get() as { n: number }).n;

describe('fetching the mailbox', () => {
  it('reads the last 14 days on the first run, then only new mail', async () => {
    const { rt, mailbox } = inboxSetup();
    mailbox.deliver(rawReply({ text: 'Old one, tell me more', date: 'Mon, 16 Nov 2026 08:00:00 +0000' }), daysAgo(22));
    mailbox.deliver(rawReply({ text: 'Recent: tell me more' }), daysAgo(1));
    const first = await checkMailboxNow(rt);
    expect(first.newMessages).toBe(1);
    expect(rt.store.getMeta('imap_last_uid')).toBe('2');
    mailbox.deliver(rawReply({ text: 'Another one?' }), NOW);
    const second = await checkMailboxNow(rt);
    expect(second.newMessages).toBe(1);
    expect(second.newThreads).toBe(0);
    expect(rt.store.getMeta('imap_last_uid')).toBe('3');
    expect(count(rt, 'SELECT COUNT(*) AS n FROM mail_messages WHERE direction = \'in\'')).toBe(2);
  });

  it('drops mail that is not ours, without storing it', async () => {
    const { rt, mailbox } = inboxSetup();
    mailbox.deliver(rawReply({ from: 'Shop <offers@shop.example.com>', inReplyTo: null, text: 'Big sale!' }), NOW);
    const r = await checkMailboxNow(rt);
    expect(r.newMessages).toBe(0);
    expect(count(rt, 'SELECT COUNT(*) AS n FROM mail_messages')).toBe(0);
  });

  it('starts again from 14 days when the folder is renumbered, skipping known messages', async () => {
    const { rt, mailbox } = inboxSetup();
    mailbox.deliver(rawReply({ text: 'First, tell me more', messageId: 'm1@example.net' }), daysAgo(1));
    await checkMailboxNow(rt);
    mailbox.renumber();
    mailbox.deliver(rawReply({ text: 'Second?', messageId: 'm2@example.net' }), NOW);
    const r = await checkMailboxNow(rt);
    expect(r.newMessages).toBe(1);
    expect(rt.store.getMeta('imap_uid_validity')).toBe('2');
    expect(count(rt, "SELECT COUNT(*) AS n FROM mail_messages WHERE direction = 'in'")).toBe(2);
  });

  it('counts failures, warns after 3 in a row and says when it works again', async () => {
    const { rt, mailbox } = inboxSetup();
    mailbox.failWith = new MailboxError('The mail password was refused.', true);
    for (let i = 0; i < 4; i += 1) await checkMailboxNow(rt);
    expect(rt.store.getMeta('imap_failures')).toBe('4');
    const status = mailboxStatus(rt);
    expect(status.failing).toBe(true);
    expect(status.message).toBe('The mail password was refused.');
    expect(count(rt, "SELECT COUNT(*) AS n FROM updates WHERE kind = 'inbox.failing'")).toBe(1);
    mailbox.failWith = null;
    await checkMailboxNow(rt);
    expect(mailboxStatus(rt)).toMatchObject({ failing: false, connected: true, message: null });
    expect(count(rt, "SELECT COUNT(*) AS n FROM updates WHERE kind = 'inbox.recovered'")).toBe(1);
  });

  it('backs off after the mail server refuses the password, while Check now still tries', async () => {
    const { rt, mailbox } = inboxSetup();
    mailbox.failWith = new MailboxError('The mail password was refused.', true);
    await inboxFetchJob.run(rt);
    expect(mailbox.connects).toBe(1);
    await inboxFetchJob.run(rt);
    expect(mailbox.connects).toBe(1);
    await checkMailboxNow(rt);
    expect(mailbox.connects).toBe(2);
    // Two refusals: the job waits an hour.
    rt.store.setMeta('imap_last_check_at', new Date(NOW.getTime() - 31 * 60_000).toISOString());
    await inboxFetchJob.run(rt);
    expect(mailbox.connects).toBe(2);
    rt.store.setMeta('imap_last_check_at', new Date(NOW.getTime() - 61 * 60_000).toISOString());
    mailbox.failWith = null;
    await inboxFetchJob.run(rt);
    expect(mailbox.connects).toBe(3);
    expect(rt.store.getMeta('imap_auth_failures')).toBeNull();
  });

  it('closes the mailbox while a batch is sorted and opens it again for the next batch', async () => {
    const { rt, mailbox } = inboxSetup();
    for (let i = 0; i < 30; i += 1) mailbox.deliver(rawReply({ text: `Question ${i}?` }), NOW);
    const r = await checkMailboxNow(rt);
    expect(r.newMessages).toBe(30);
    expect(mailbox.connects).toBe(2);
    expect(mailbox.closed).toBeGreaterThanOrEqual(2);
  });

  it('threads a reply under our weekly email and publishes an update', async () => {
    const { rt, mailbox, campaignId, meera } = inboxSetup();
    mailbox.deliver(rawReply({ text: 'Sounds good, tell me more' }), NOW);
    await checkMailboxNow(rt);
    const page = listThreads(rt, { filter: 'needs_reply' });
    expect(page.counts).toMatchObject({ needs_reply: 1, interested: 1, all: 1, done: 0 });
    const item = page.items[0];
    expect(item).toMatchObject({ contactId: meera, contactName: 'Meera Nair', label: 'interested', unread: true, needsReply: true, emailId: campaignId, messageCount: 2 });
    const detail = getThread(rt, item?.id ?? 0, { markRead: true });
    expect(detail?.messages[0]).toMatchObject({ direction: 'out', kind: 'campaign' });
    expect(detail?.suggestion?.by).toBe('template');
    expect(detail?.greeting).toBe('Hi Meera,');
    expect(listThreads(rt, { filter: 'all' }).items[0]?.unread).toBe(false);
    const update = rt.store.db.prepare("SELECT title, body, label FROM updates WHERE kind = 'reply.received'").get() as { title: string; body: string; label: string };
    expect(update.title).toBe('Reply from Meera: interested');
    expect(update.title).not.toContain('@');
    expect(update.label).toBe('interested');
  });

  it('a request to stop puts the contact on Do not email at once', async () => {
    const { rt, mailbox, meera } = inboxSetup();
    mailbox.deliver(rawReply({ text: 'Please remove me from your list.' }), NOW);
    await checkMailboxNow(rt);
    expect(rt.store.isSuppressed('meera@example.net')).toBe(true);
    expect(rt.store.getConsent(meera)?.status).toBe('withdrawn');
    const item = listThreads(rt, { filter: 'all' }).items[0];
    expect(item).toMatchObject({ label: 'unsubscribe_request', needsReply: false, doNotEmail: true });
    const detail = getThread(rt, item?.id ?? 0, { markRead: false });
    expect(detail?.canSend).toBe(false);
    expect(detail?.cannotSendReason).toMatch(/Do not email/);
    const update = rt.store.db.prepare("SELECT title FROM updates WHERE kind = 'contact.do_not_email'").get() as { title: string };
    expect(update.title).toBe('Meera asked to stop emails. Added to Do not email.');
  });

  it('never reads our own quoted footer as a request to stop', async () => {
    const { rt, mailbox, meera } = inboxSetup();
    const quoted = [
      'Sounds good, tell me more.',
      '',
      '---- On Mon, 07 Dec 2026 10:00:00 +0530 Example Platform wrote ----',
      '',
      'Our fabric library now has 1,200 swatches.',
      'Unsubscribe with one click: https://agent.example.com/u/abcdefghijklmnopqrstuvwxyz.0123456789',
    ].join('\n');
    mailbox.deliver(rawReply({ text: quoted }), NOW);
    await checkMailboxNow(rt);
    expect(rt.store.isSuppressed('meera@example.net')).toBe(false);
    expect(rt.store.getConsent(meera)?.status).toBe('granted');
    expect(listThreads(rt, { filter: 'all' }).items[0]).toMatchObject({ label: 'interested', needsReply: true });
  });

  it('stops the person who asked, not the contact they replied in copy of', async () => {
    const { rt, mailbox, meera } = inboxSetup();
    const raj = rt.store.upsertContact({ email: 'raj@example.net', name: 'Raj Mehta', segment: 'fashion' }).id;
    rt.store.setConsent(raj, { status: 'granted', method: 'form', consentedAt: '2026-11-01T04:30:00Z', proof: 'form' });
    mailbox.deliver(rawReply({ from: 'Raj Mehta <raj@example.net>', text: 'Please take me off this, thanks.' }), NOW);
    await checkMailboxNow(rt);
    expect(rt.store.isSuppressed('raj@example.net')).toBe(true);
    expect(rt.store.getConsent(raj)?.status).toBe('withdrawn');
    expect(rt.store.isSuppressed('meera@example.net')).toBe(false);
    expect(rt.store.getConsent(meera)?.status).toBe('granted');
    const update = rt.store.db.prepare("SELECT title FROM updates WHERE kind = 'contact.do_not_email'").get() as { title: string };
    expect(update.title).toBe('Raj asked to stop emails. Added to Do not email.');
  });

  it('labels out-of-office replies without asking for an answer', async () => {
    const { rt, mailbox } = inboxSetup();
    mailbox.deliver(rawReply({ subject: 'Automatic reply: Find any fabric', text: 'I am away until Monday.', headers: { 'Auto-Submitted': 'auto-replied' } }), NOW);
    await checkMailboxNow(rt);
    const item = listThreads(rt, { filter: 'all' }).items[0];
    expect(item).toMatchObject({ label: 'out_of_office', needsReply: false });
    expect(count(rt, "SELECT COUNT(*) AS n FROM updates WHERE kind = 'reply.received'")).toBe(0);
  });

  it('an automatic reply never hides a reply that still needs an answer', async () => {
    const { rt, mailbox } = inboxSetup();
    mailbox.deliver(rawReply({ text: 'Sounds good, tell me more', messageId: 'person@example.net' }), NOW);
    mailbox.deliver(rawReply({ subject: 'Out of office', inReplyTo: 'person@example.net', text: 'Away this week.', headers: { 'Auto-Submitted': 'auto-replied' } }), NOW);
    await checkMailboxNow(rt);
    const item = listThreads(rt, { filter: 'all' }).items[0];
    expect(item).toMatchObject({ label: 'interested', needsReply: true, messageCount: 3 });
  });

  it('does not keep mail from a person whose details were erased', async () => {
    const { rt, mailbox } = inboxSetup();
    rt.store.eraseContact('meera@example.net', 'app (Anil)');
    mailbox.deliver(rawReply({ text: 'Tell me more' }), NOW);
    const r = await checkMailboxNow(rt);
    expect(r.newMessages).toBe(0);
    expect(count(rt, 'SELECT COUNT(*) AS n FROM mail_threads')).toBe(0);
  });

  it('is off in demo mode and when no inbox is set up', async () => {
    const { rt, mailbox } = inboxSetup({ env: { IMAP_HOST: '' } });
    mailbox.deliver(rawReply({}), NOW);
    expect((await checkMailboxNow(rt)).newMessages).toBe(0);
    expect(mailboxStatus(rt).mode).toBe('off');
    expect(mailbox.connects).toBe(0);
  });
});

describe('large mailboxes', () => {
  it('reads at most 200 messages a run, in small batches, and carries on next time', async () => {
    const { rt, mailbox } = inboxSetup();
    for (let i = 0; i < 230; i += 1) mailbox.deliver(rawReply({ from: 'Shop <offers@shop.example.com>', inReplyTo: null, text: `Offer ${i}` }), NOW);
    let calls = 0;
    const fetchSince = mailbox.fetchSince.bind(mailbox);
    mailbox.fetchSince = async (uid, max) => {
      calls += 1;
      expect(max).toBeLessThanOrEqual(25);
      return fetchSince(uid, max);
    };
    await checkMailboxNow(rt);
    expect(rt.store.getMeta('imap_last_uid')).toBe('200');
    expect(calls).toBe(8);
    await checkMailboxNow(rt);
    expect(rt.store.getMeta('imap_last_uid')).toBe('230');
  });
});
