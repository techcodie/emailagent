import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { applyDeliveryReport, readDeliveryReport } from '../src/inbox/bounces.js';
import { checkMailboxNow, setMailboxFactory } from '../src/inbox/service.js';
import { runSendTick } from '../src/send/worker.js';
import { CAMPAIGN_MESSAGE_ID, inboxSetup, rawBounce } from './helpers/inbox.js';

beforeAll(() => {
  process.env.OUTREACH_SILENT = '1';
});
afterEach(() => setMailboxFactory(null));

function events(rt: ReturnType<typeof inboxSetup>['rt']): Array<{ type: string; campaign_id: number | null; contact_id: number | null }> {
  return rt.store.db.prepare('SELECT type, campaign_id, contact_id FROM email_events ORDER BY id').all() as Array<{ type: string; campaign_id: number | null; contact_id: number | null }>;
}

describe('bounce reports in the mailbox', () => {
  it('reads the status, action, recipient and our Message-ID', () => {
    const report = readDeliveryReport(rawBounce({ recipient: 'meera@example.net', status: '5.1.1', originalMessageId: CAMPAIGN_MESSAGE_ID }));
    expect(report).toMatchObject({ status: '5.1.1', action: 'failed', recipient: 'meera@example.net' });
    expect(report?.messageIds).toContain(CAMPAIGN_MESSAGE_ID);
  });

  it('a 5.1.1 report puts the address on Do not email and records a hard bounce', async () => {
    const { rt, mailbox, campaignId, meera } = inboxSetup();
    mailbox.deliver(rawBounce({ recipient: 'meera@example.net', status: '5.1.1', originalMessageId: CAMPAIGN_MESSAGE_ID }), new Date('2026-12-08T08:40:00Z'));
    const result = await checkMailboxNow(rt);
    expect(result.newThreads).toBe(0);
    expect(rt.store.isSuppressed('meera@example.net')).toBe(true);
    expect(events(rt)).toEqual([{ type: 'hard_bounce', campaign_id: campaignId, contact_id: meera }]);
    const thread = rt.store.db.prepare('SELECT COUNT(*) AS n FROM mail_threads').get() as { n: number };
    expect(thread.n).toBe(0);
    const update = rt.store.db.prepare("SELECT kind FROM updates WHERE kind = 'contact.bounced'").get();
    expect(update).toBeTruthy();
  });

  it('a 4.x.x report is a soft bounce only', () => {
    const { rt } = inboxSetup();
    const report = readDeliveryReport(rawBounce({ recipient: 'meera@example.net', status: '4.2.2', action: 'delayed', originalMessageId: CAMPAIGN_MESSAGE_ID }));
    expect(report && applyDeliveryReport(rt.store, report)).toBe('soft');
    expect(rt.store.isSuppressed('meera@example.net')).toBe(false);
    expect(events(rt).map((e) => e.type)).toEqual(['soft_bounce']);
  });

  it('ignores reports about people we never emailed', () => {
    const { rt } = inboxSetup();
    const report = readDeliveryReport(rawBounce({ recipient: 'stranger@example.com', status: '5.1.1', originalMessageId: 'other@elsewhere' }));
    expect(report && applyDeliveryReport(rt.store, report)).toBe('ignored');
    expect(events(rt)).toEqual([]);
  });

  it('ignores a forged report that returns none of our Message-IDs, even about a contact', async () => {
    const { rt, mailbox } = inboxSetup();
    const forged = rawBounce({ recipient: 'ravi@example.org', status: '5.1.1', originalMessageId: 'made-up@attacker.example' }).replace(
      'From: Mail Delivery System <MAILER-DAEMON@mail.example.com>',
      'From: Mail Delivery System <mailer-daemon@attacker.example>',
    );
    mailbox.deliver(forged);
    await checkMailboxNow(rt);
    expect(rt.store.isSuppressed('ravi@example.org')).toBe(false);
    expect(events(rt)).toEqual([]);
  });

  it('hard bounces count towards the automatic pause', async () => {
    const { rt, mailbox, campaignId } = inboxSetup();
    rt.store.db.prepare("UPDATE campaigns SET status = 'sending', send_at = '2026-12-08T08:55:00.000Z' WHERE id = ?").run(campaignId);
    mailbox.deliver(rawBounce({ recipient: 'meera@example.net', status: '5.1.1', originalMessageId: CAMPAIGN_MESSAGE_ID }));
    mailbox.deliver(rawBounce({ recipient: 'ravi@example.org', status: '5.1.1', originalMessageId: 'weekly-1-ravi@mail.example.com' }));
    await checkMailboxNow(rt);
    await runSendTick({ store: rt.store, cfg: rt.cfg, transport: rt.transport, now: () => rt.now() });
    expect(rt.store.getCampaign(campaignId)?.status).toBe('paused');
  });
});
