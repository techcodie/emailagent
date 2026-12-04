import { describe, expect, it } from 'vitest';
import { hashPassword } from '../src/auth/passwords.js';
import { insertUser } from '../src/auth/users.js';
import type { Store } from '../src/db/store.js';
import { listUpdates, markRead, unreadCount } from '../src/updates/list.js';
import { publishUpdate } from '../src/updates/publish.js';
import { formatLocal } from '../src/util/time.js';
import { memoryStore } from './helpers/config.js';

function campaign(store: Store, status: 'draft' | 'blocked' = 'draft'): number {
  return store.createCampaign({
    runId: null,
    featureId: 'fabric-library',
    segment: 'fashion',
    status,
    subject: 'Find any fabric in seconds',
    preheader: 'Search by colour',
    paragraphs: ['One.', 'Two.', 'Three.'],
    linkText: 'Open',
    linkUrl: 'https://www.example.com/fabrics',
    image: null,
    facts: [],
    claimMap: [],
    qa: { verdict: status === 'draft' ? 'pass' : 'block', checks: status === 'draft' ? [] : [{ level: 'block', code: 'x', message: 'A price is not on the website' }], ai: null, checkedAt: new Date().toISOString() },
    writer: 'offline-template',
  }).id;
}

const titles = (store: Store): string[] => listUpdates(store, 1, { limit: 100 }).items.map((u) => `${u.kind}: ${u.title}`).reverse();

describe('audit entries become updates', () => {
  it('maps every row of the table', async () => {
    const store = memoryStore();
    insertUser(store, { name: 'Anil', email: 'anil@example.com', role: 'owner', receivesApprovals: true, passwordHash: await hashPassword('a-long-password') });
    const id = campaign(store);
    const blocked = campaign(store, 'blocked');
    const { id: contactId } = store.upsertContact({ email: 'meera@example.org', name: 'Meera Shah', segment: 'fashion' });
    store.audit('scheduler', 'campaign.draft', id, { verdict: 'pass' });
    store.audit('scheduler', 'campaign.draft', blocked, { verdict: 'block' });
    const runId = store.startRun('weekly');
    store.finishRun(runId, 'failed', 'The website could not be read');
    store.audit('scheduler', 'run.draft', null, { runId, outcome: 'failed' });
    store.audit('mcp-client', 'campaign.client_draft', id, {});
    store.audit('app (Anil)', 'campaign.edit', id, {});
    store.audit('system', 'campaign.request_approval', id, {});
    store.audit('anil@example.com', 'campaign.approve', id, { sendAt: '2026-12-08T05:30:00.000Z' });
    store.audit('app (Anil)', 'campaign.reject', id, { note: 'Not this week' });
    store.audit('system', 'campaign.expire', id, {});
    store.audit('cli (anil)', 'campaign.test_send', id, { count: 1 });
    store.audit('system', 'campaign.start_sending', id, {});
    store.audit('system', 'campaign.wave_done', id, { wave: 1, sent: 42, day: '2026-12-08' });
    store.audit('system', 'campaign.daily_cap', id, { continuesAt: '2026-12-09T05:30:00.000Z' });
    store.audit('system', 'campaign.pause', id, { reason: 'too many bounces' });
    store.audit('system', 'campaign.late_limit', id, { reason: 'complaints' });
    store.audit('app (Anil)', 'campaign.resume', id, { note: 'checked' });
    store.audit('app (Anil)', 'campaign.cancel', id, {});
    store.audit('system', 'campaign.sent', id, { sent: 44 });
    store.stopAllSending('checking the list', 'app (Anil)');
    store.resumeAllSending('all fine', 'app (Anil)');
    store.audit('recipient', 'contact.unsubscribe', id, { contactId });
    store.audit('ses-webhook', 'suppression.add', null, { reason: 'hard_bounce', contactId });
    store.audit('ses-webhook', 'suppression.add', null, { reason: 'complaint' });
    store.audit('app (Anil)', 'suppression.add', null, { reason: 'manual', contactId });
    store.audit('cli', 'contact.erase', null, {});
    store.audit('cli', 'contacts.import', null, { created: 10, updated: 2, trackA: 8 });
    store.audit('system', 'report.weekly', null, {});
    store.audit('app (Anil)', 'reply.sent', null, { threadId: 3, contactId });
    store.audit('app (Anil)', 'thread.done', null, { threadId: 3 });
    store.audit('app (Anil)', 'feature.save', null, { name: 'Fabric library', created: true });
    store.audit('app (Anil)', 'feature.live', null, { name: 'Fabric library', live: false });
    store.audit('app (Anil)', 'settings.change', null, { section: 'company' });
    store.audit('app (Anil)', 'team.change', null, {});
    store.audit('claude (Claude) for Anil', 'oauth.grant', null, { clientName: 'Claude' });
    store.audit('app (Anil)', 'oauth.revoke', null, {});
    store.audit('app (Anil)', 'demo.load', null, {});

    const all = titles(store);
    expect(all).toEqual([
      'email.drafted: Draft written: "Find any fabric in seconds"',
      'email.checks_passed: Checks passed',
      'email.blocked: Draft stopped: A price is not on the website',
      "email.draft_failed: This week's draft could not be written",
      'email.drafted: Draft written with Claude: "Find any fabric in seconds"',
      'email.edited: Draft changed by Anil',
      'email.approval_requested: Waiting for your OK: "Find any fabric in seconds"',
      `email.approved: Approved by Anil. Sends ${formatLocal(new Date('2026-12-08T05:30:00.000Z'), process.env.TIMEZONE || 'Asia/Kolkata')}`,
      'email.rejected: Not approved: Not this week',
      'email.expired: Approval time ran out',
      'email.test_sent: Test sent',
      'email.sending_started: Sending started',
      'email.wave_sent: Wave 1 sent to 42 people',
      "email.daily_cap: Today's limit reached. The rest go on Wednesday",
      'email.paused: Paused: too many bounces',
      'email.late_limit: Paused: complaints',
      'email.resumed: Resumed by Anil',
      'email.cancelled: Cancelled',
      'email.finished: Finished: sent to 44 people',
      'sending.stopped: All sending stopped: checking the list',
      'sending.resumed: Sending switched back on',
      'contact.unsubscribed: Meera unsubscribed',
      "contact.bounced: Meera's address bounced. Added to Do not email",
      'contact.complained: Someone marked an email as spam. Added to Do not email',
      'contact.do_not_email: Meera added to Do not email',
      "contact.erased: A contact's details were erased",
      'contacts.imported: 12 contacts imported (8 can be emailed)',
      'report.ready: Weekly report ready',
      'reply.sent: Reply sent to Meera',
      'feature.added: Feature added: Fabric library',
      'feature.changed: Fabric library is no longer live',
      'settings.changed: Settings changed: company',
      'team.changed: Team changed',
      'claude.connected: Claude connected (Claude)',
      'claude.disconnected: A connected Claude app was removed',
      'demo.loaded: Demo data loaded',
    ]);
    for (const line of all) expect(line).not.toMatch(/@/);
    const approved = listUpdates(store, 1, { limit: 100 }).items.find((u) => u.kind === 'email.approved');
    expect(approved).toMatchObject({ actor: 'Anil', emailId: id, href: `/emails/${id}`, tone: 'good' });
  });

  it('dedupes by key, keeps unread per person, and marks read', async () => {
    const store = memoryStore();
    const a = insertUser(store, { name: 'A', email: 'a@example.com', role: 'owner', receivesApprovals: true, passwordHash: null });
    const b = insertUser(store, { name: 'B', email: 'b@example.com', role: 'viewer', receivesApprovals: false, passwordHash: null });
    const first = publishUpdate(store, { kind: 'inbox.failing', title: 'The inbox cannot be reached', tone: 'problem', dedupeKey: 'inbox.failing:2026-12-05' });
    expect(first).not.toBeNull();
    expect(publishUpdate(store, { kind: 'inbox.failing', title: 'again', tone: 'problem', dedupeKey: 'inbox.failing:2026-12-05' })).toBeNull();
    publishUpdate(store, { kind: 'reply.received', title: 'Reply from Meera', tone: 'good', label: 'interested', threadId: 4 });
    expect(unreadCount(store, Number(a.id))).toBe(2);
    expect(markRead(store, Number(a.id), first?.id ?? 0)).toBe(1);
    expect(unreadCount(store, Number(b.id))).toBe(2);
    const page = listUpdates(store, Number(a.id), { unread: '1' });
    expect(page.items.map((u) => u.label)).toEqual(['interested']);
    expect(listUpdates(store, Number(a.id), { threadId: 4 }).items).toHaveLength(1);
    const paged = listUpdates(store, Number(a.id), { limit: 1 });
    expect(paged.nextBefore).not.toBeNull();
    expect(listUpdates(store, Number(a.id), { before: paged.nextBefore ?? 0 }).items).toHaveLength(1);
  });

  it('erasing a contact clears contact ids from updates and deletes their threads', () => {
    const store = memoryStore();
    const { id: contactId } = store.upsertContact({ email: 'meera@example.org', name: 'Meera', segment: 'fashion' });
    publishUpdate(store, { kind: 'reply.received', title: 'Reply from Meera', tone: 'good', contactId });
    const now = new Date().toISOString();
    store.db
      .prepare('INSERT INTO mail_threads (contact_id, contact_email, subject, last_message_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(contactId, 'meera@example.org', 'Re: hello', now, now, now);
    store.eraseContact('meera@example.org', 'cli');
    expect((store.db.prepare('SELECT COUNT(*) AS n FROM updates WHERE contact_id IS NOT NULL').get() as { n: number }).n).toBe(0);
    expect((store.db.prepare('SELECT COUNT(*) AS n FROM mail_threads').get() as { n: number }).n).toBe(0);
  });
});
