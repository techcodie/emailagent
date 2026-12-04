import { beforeAll, describe, expect, it } from 'vitest';
import { approveCampaign } from '../src/approval.js';
import type { Config } from '../src/config.js';
import type { Store } from '../src/db/store.js';
import { cancelCampaign } from '../src/pipeline/run.js';
import { MemoryTransport, toTransportError } from '../src/send/transport.js';
import { pauseCampaign, resumeCampaign, runSendTick, type TickReport } from '../src/send/worker.js';
import { TransportError, type Campaign, type NewCampaign, type OutgoingMessage, type SendResult } from '../src/types.js';
import { memoryStore, testConfig } from './helpers/config.js';

beforeAll(() => {
  process.env.OUTREACH_SILENT = '1';
});

// Approved on Monday 7 Dec 2026, 10:00 IST; the send slot is Tuesday 11:00 IST.
const MONDAY = new Date('2026-12-07T04:30:00.000Z');
const TUESDAY = new Date('2026-12-08T05:30:00.000Z');
const WEDNESDAY = new Date('2026-12-09T05:30:00.000Z');
const THURSDAY = new Date('2026-12-10T05:30:00.000Z');
const minutes = (base: Date, n: number): Date => new Date(base.getTime() + n * 60_000);
const days = (base: Date, n: number): Date => new Date(base.getTime() + n * 86_400_000);

/** A complaint we could not match to a campaign, received at `at`. */
function complaintAt(store: Store, at: Date, email: string): void {
  store.addEvent({ email, type: 'complaint' });
  store.db.prepare('UPDATE email_events SET created_at = ? WHERE id = (SELECT MAX(id) FROM email_events)').run(at.toISOString());
}

/** An earlier campaign that sent `n` emails at `sentAt`. */
function earlierCampaign(store: Store, n: number, sentAt: Date): Campaign {
  const earlier = store.createCampaign(newCampaign({ status: 'sent', featureId: 'tech-pack' }));
  store.insertRecipients(
    earlier.id,
    Array.from({ length: n }, (_, i) => ({ contactId: 5000 + i, email: `old${i}@example.net`, firstName: null, consentAt: null, wave: 1 as const })),
  );
  for (let i = 0; i < n; i += 1) store.markSent(earlier.id, 5000 + i, `old-${i}@mail.example.com`, '2026-11-30');
  store.db.prepare('UPDATE recipients SET sent_at = ? WHERE campaign_id = ?').run(sentAt.toISOString(), earlier.id);
  return earlier;
}

/** MemoryTransport whose sends can fail per message. */
class ScriptedTransport extends MemoryTransport {
  readonly failedTo: string[] = [];

  constructor(private readonly script: (m: OutgoingMessage) => TransportError | null = () => null) {
    super();
  }

  override async send(message: OutgoingMessage): Promise<SendResult> {
    const failure = this.script(message);
    if (failure) {
      this.failedTo.push(message.to);
      throw failure;
    }
    return super.send(message);
  }
}

function newCampaign(overrides: Partial<NewCampaign> = {}): NewCampaign {
  return {
    runId: null,
    featureId: 'fabric-library',
    segment: 'fashion',
    status: 'draft',
    subject: 'Find any fabric in seconds',
    preheader: 'Search by colour, weave and weight',
    paragraphs: ['One.', 'Two.', 'Three.'],
    linkText: 'Open the fabric library',
    linkUrl: 'https://www.example.com/fabrics',
    image: null,
    facts: [],
    claimMap: [],
    qa: { verdict: 'pass', checks: [], ai: null, checkedAt: '2026-12-07T04:00:00.000Z' },
    writer: 'offline-template',
    ...overrides,
  };
}

const reader = (i: number): string => `reader${i}@example.org`;

function addReaders(store: Store, n: number, segment = 'fashion', from = 1): number[] {
  const ids: number[] = [];
  for (let i = from; i < from + n; i += 1) {
    const { id } = store.upsertContact({
      email: reader(i),
      segment,
      name: 'asha rao',
      lastActivityAt: new Date(Date.UTC(2026, 11, 1) - i * 60_000).toISOString(),
    });
    store.setConsent(id, { status: 'granted', method: 'form', consentedAt: '2026-11-01T04:30:00Z', proof: 'form' });
    ids.push(id);
  }
  return ids;
}

interface Setup {
  store: Store;
  cfg: Config;
  transport: ScriptedTransport;
  campaign: Campaign;
  contacts: number[];
  sleeps: number[];
  tick: (at: Date) => Promise<TickReport>;
  readerMail: () => OutgoingMessage[];
  teamMail: () => OutgoingMessage[];
}

function setUp(opts: { readers?: number; env?: Record<string, string>; script?: (m: OutgoingMessage) => TransportError | null } = {}): Setup {
  const store = memoryStore();
  const cfg = testConfig(opts.env);
  const transport = new ScriptedTransport(opts.script);
  const contacts = addReaders(store, opts.readers ?? 25);
  const campaign = store.createCampaign(newCampaign());
  approveCampaign({ store, cfg, now: MONDAY }, campaign.id, 'approver@example.com');
  const sleeps: number[] = [];
  return {
    store,
    cfg,
    transport,
    campaign,
    contacts,
    sleeps,
    tick: (at: Date) =>
      runSendTick({
        store,
        cfg,
        transport,
        now: () => at,
        sleep: async (ms) => {
          sleeps.push(ms);
        },
      }),
    readerMail: () => transport.sent.filter((m) => m.to.endsWith('@example.org')),
    teamMail: () => transport.sent.filter((m) => m.to === 'approver@example.com'),
  };
}

describe('waves', () => {
  it('sends nothing before the send slot', async () => {
    const s = setUp();
    expect(s.store.requireCampaign(s.campaign.id)).toMatchObject({ status: 'approved', sendAt: TUESDAY.toISOString() });
    expect(s.store.countQueued(s.campaign.id)).toBe(25);
    const report = await s.tick(minutes(TUESDAY, -1));
    expect(report).toEqual({ stopped: false, campaigns: [] });
    expect(s.transport.sent).toHaveLength(0);
    expect(s.store.requireCampaign(s.campaign.id).status).toBe('approved');
  });

  it('sends wave 1 at the slot, waits 120 minutes for the check, then sends wave 2 and reports', async () => {
    const s = setUp({ readers: 25 });
    const first = await s.tick(TUESDAY);
    expect(first.campaigns).toEqual([
      expect.objectContaining({ id: s.campaign.id, sent: 3, failed: 0, skipped: 0, status: 'sending', note: expect.stringContaining('Wave 1 done') }),
    ]);
    expect(s.readerMail().map((m) => m.to)).toEqual([reader(1), reader(2), reader(3)]);
    expect(s.store.requireCampaign(s.campaign.id).nextWaveAt).toBe(minutes(TUESDAY, 120).toISOString());

    const during = await s.tick(minutes(TUESDAY, 119));
    expect(during.campaigns[0]).toMatchObject({ sent: 0, status: 'sending', note: expect.stringContaining('Wave 2 follows') });
    expect(s.readerMail()).toHaveLength(3);

    const second = await s.tick(minutes(TUESDAY, 120));
    expect(second.campaigns[0]).toMatchObject({ sent: 22, status: 'sent' });
    expect(new Set(s.readerMail().map((m) => m.to)).size).toBe(25);
    expect(s.store.requireCampaign(s.campaign.id)).toMatchObject({ status: 'sent', sentAt: minutes(TUESDAY, 120).toISOString() });

    // Each email is personal: greeting, its own unsubscribe and click links, our From and Reply-To.
    const mail = s.readerMail()[0];
    expect(mail).toMatchObject({ from: 'Example Platform <hello@mail.example.com>', replyTo: 'team@example.com', subject: 'Find any fabric in seconds' });
    expect(mail?.text).toContain('Hi Asha,');
    expect(mail?.headers['List-Unsubscribe']).toMatch(/^<https:\/\/agent\.example\.com\/u\/[\w-]+\.[\w-]+>$/);
    expect(mail?.headers['Feedback-ID']).toBe(`${s.campaign.id}:fashion:feature:example-platform`);
    expect(mail?.html).toMatch(/href="https:\/\/agent\.example\.com\/c\/[\w-]+\.[\w-]+"/);
    expect(s.store.queuedRecipients(s.campaign.id, 2, 100)).toHaveLength(0);
    expect(s.store.sentOnLocalDay('2026-12-08')).toBe(25);

    // The team gets a summary, and the audit trail has every step.
    const summary = s.teamMail().at(-1);
    expect(summary?.subject).toBe(`[emailagent] Campaign ${s.campaign.id} sent: 25 emails`);
    expect(summary?.text).toContain('Sent: 25');
    expect(summary?.html).toBe('');
    const actions = s.store.auditLog({ campaignId: s.campaign.id }).map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(['campaign.approve', 'campaign.start_sending', 'campaign.wave1_done', 'campaign.sent']));
  });

  it('works through due campaigns one at a time, in id order', async () => {
    const s = setUp({ readers: 2, env: { WAVE_FIRST_PERCENT: '100' } });
    addReaders(s.store, 2, 'film_ott', 100);
    const film = s.store.createCampaign(newCampaign({ segment: 'film_ott', featureId: 'costume-tracker' }));
    approveCampaign({ store: s.store, cfg: s.cfg, now: MONDAY }, film.id, 'approver@example.com');
    const report = await s.tick(TUESDAY);
    expect(report.campaigns.map((c) => [c.id, c.sent, c.status])).toEqual([
      [s.campaign.id, 2, 'sent'],
      [film.id, 2, 'sent'],
    ]);
    expect(s.readerMail().map((m) => m.to)).toEqual([reader(1), reader(2), reader(100), reader(101)]);
  });
});

describe('right before each send', () => {
  it('skips people who unsubscribed or lost consent after approval', async () => {
    const s = setUp({ readers: 5, env: { WAVE_FIRST_PERCENT: '100' } });
    s.store.suppress({ email: reader(2) }, 'unsubscribed', null, 'one_click');
    s.store.withdrawConsent(s.contacts[3] ?? 0, 'email');
    const report = await s.tick(TUESDAY);
    expect(report.campaigns[0]).toMatchObject({ sent: 3, skipped: 2, status: 'sent' });
    expect(s.readerMail().map((m) => m.to)).toEqual([reader(1), reader(3), reader(5)]);
    expect(s.store.campaignStats(s.campaign.id)).toMatchObject({ sent: 3, skipped: 2 });
  });
});

describe('a send whose result is not recorded', () => {
  it('never emails a person twice when the database fails after the mail server took the email', async () => {
    const s = setUp({ readers: 3, env: { WAVE_FIRST_PERCENT: '100' } });
    const markSent = s.store.markSent.bind(s.store);
    let failNext = true;
    s.store.markSent = (...args: Parameters<Store['markSent']>): void => {
      if (failNext) {
        failNext = false;
        throw new Error('database is locked');
      }
      markSent(...args);
    };
    const first = await s.tick(TUESDAY);
    expect(s.readerMail().map((m) => m.to)).toEqual([reader(1)]);
    expect(first.campaigns[0]).toMatchObject({ sent: 0, status: 'paused', note: expect.stringContaining('could not record it') });

    // The next tick counts that email as sent and tells the team; nobody is emailed twice.
    await s.tick(minutes(TUESDAY, 1));
    expect(s.store.campaignStats(s.campaign.id)).toMatchObject({ sent: 1, queued: 2 });
    expect(s.teamMail().at(-1)?.subject).toBe('[emailagent] 1 send(s) not confirmed');
    expect(s.store.auditLog({ campaignId: s.campaign.id })[0]).toMatchObject({ action: 'recipient.possibly_sent', detail: { contactId: s.contacts[0] } });
    resumeCampaign({ store: s.store, cfg: s.cfg }, s.campaign.id, 'Database checked', 'cli:me');
    expect((await s.tick(minutes(TUESDAY, 2))).campaigns[0]).toMatchObject({ sent: 2, status: 'sent' });
    expect(s.readerMail().map((m) => m.to)).toEqual([reader(1), reader(2), reader(3)]);
  });

  it('treats a claim left by a worker that stopped mid-send as possibly sent', async () => {
    const s = setUp({ readers: 2, env: { WAVE_FIRST_PERCENT: '100' } });
    s.store.transition(s.campaign.id, ['approved'], 'sending');
    expect(s.store.claimRecipient(s.campaign.id, s.contacts[0] ?? 0, TUESDAY.toISOString())).toBe(true);
    expect(s.store.countQueued(s.campaign.id)).toBe(1);

    const report = await s.tick(minutes(TUESDAY, 1));
    expect(report.campaigns[0]).toMatchObject({ sent: 1, status: 'sent' });
    expect(s.readerMail().map((m) => m.to)).toEqual([reader(2)]);
    const settled = s.store.findLatestSentRecipientByEmail(reader(1));
    expect(settled).toMatchObject({ status: 'sent', sentAt: TUESDAY.toISOString(), localDay: '2026-12-08', claimedAt: null });
    expect(settled?.error).toContain('Possibly sent');
    expect(s.store.sentOnLocalDay('2026-12-08')).toBe(2);
  });
});

describe('daily caps and rate', () => {
  it('starts every sending day with its own first wave and check, not only the first day', async () => {
    const s = setUp({ readers: 30, env: { WARMUP_DAILY_CAPS: '4,20' } });
    expect((await s.tick(TUESDAY)).campaigns[0]).toMatchObject({ sent: 1, note: expect.stringContaining('Wave 1 done') });
    expect((await s.tick(minutes(TUESDAY, 120))).campaigns[0]).toMatchObject({ sent: 3, note: expect.stringContaining('Daily limit of 4 reached') });

    const day2 = await s.tick(WEDNESDAY);
    expect(day2.campaigns[0]).toMatchObject({ sent: 2, status: 'sending', note: expect.stringContaining('Wave 1 done') });
    expect(s.store.requireCampaign(s.campaign.id).nextWaveAt).toBe(minutes(WEDNESDAY, 120).toISOString());
    expect((await s.tick(minutes(WEDNESDAY, 60))).campaigns[0]).toMatchObject({ sent: 0, note: expect.stringContaining('Wave 2 follows') });

    // A bounce from the day's first wave is caught at the check, before the rest of the day goes out.
    s.store.addEvent({ campaignId: s.campaign.id, contactId: s.contacts[4] ?? 0, type: 'hard_bounce' });
    const check = await s.tick(minutes(WEDNESDAY, 120));
    expect(check.campaigns[0]).toMatchObject({ sent: 0, status: 'paused', note: expect.stringContaining('Hard bounces reached') });
    expect(s.readerMail()).toHaveLength(6);
    expect(s.store.auditLog({ campaignId: s.campaign.id }).filter((a) => a.action === 'campaign.day_start').map((a) => a.detail)).toEqual([
      expect.objectContaining({ day: '2026-12-09', wave1: 2 }),
      expect.objectContaining({ day: '2026-12-08', wave1: 1 }),
    ]);
  });

  it('moves a campaign to the next send slot when the day of its slot has passed', async () => {
    const s = setUp({ readers: 3, env: { WAVE_FIRST_PERCENT: '100' } });
    // The worker was down on Tuesday: on Wednesday afternoon it does not send outside a slot.
    const report = await s.tick(minutes(WEDNESDAY, 300));
    expect(report.campaigns[0]).toMatchObject({ sent: 0, status: 'approved', note: expect.stringContaining('has passed') });
    expect(s.readerMail()).toHaveLength(0);
    expect(s.store.requireCampaign(s.campaign.id).sendAt).toBe(THURSDAY.toISOString());
    expect((await s.tick(THURSDAY)).campaigns[0]).toMatchObject({ sent: 3, status: 'sent' });
  });

  it('continues on the next day even when the send slots repeat every few minutes', async () => {
    const s = setUp({ readers: 5, env: { SEND_SLOTS_CRON: '*/5 * * * *', WARMUP_DAILY_CAPS: '2', WAVE_FIRST_PERCENT: '100' } });
    const slot = new Date(s.store.requireCampaign(s.campaign.id).sendAt ?? '');
    expect((await s.tick(slot)).campaigns[0]).toMatchObject({ sent: 2, note: expect.stringContaining('Daily limit of 2 reached') });
    // Midnight in India is 18:30 UTC.
    expect(s.store.requireCampaign(s.campaign.id).sendAt).toBe('2026-12-07T18:30:00.000Z');
  });

  it('keeps to the warm-up caps and continues at the next send slot', async () => {
    const s = setUp({ readers: 10, env: { WARMUP_DAILY_CAPS: '2,3', WAVE_FIRST_PERCENT: '100' } });
    const day1 = await s.tick(TUESDAY);
    expect(day1.campaigns[0]).toMatchObject({ sent: 2, status: 'sending', note: expect.stringContaining('Daily limit of 2 reached') });
    expect(s.store.requireCampaign(s.campaign.id).sendAt).toBe(WEDNESDAY.toISOString());

    expect(await s.tick(minutes(TUESDAY, 90))).toEqual({ stopped: false, campaigns: [] });
    expect(s.readerMail()).toHaveLength(2);

    const day2 = await s.tick(WEDNESDAY);
    expect(day2.campaigns[0]).toMatchObject({ sent: 3, note: expect.stringContaining('Daily limit of 3 reached') });
    expect(s.store.requireCampaign(s.campaign.id).sendAt).toBe(THURSDAY.toISOString());

    const day3 = await s.tick(THURSDAY);
    expect(day3.campaigns[0]).toMatchObject({ sent: 5, status: 'sent' });
    expect([s.store.sentOnLocalDay('2026-12-08'), s.store.sentOnLocalDay('2026-12-09'), s.store.sentOnLocalDay('2026-12-10')]).toEqual([2, 3, 5]);
  });

  it('waits between sends to keep to SEND_RATE_PER_SECOND', async () => {
    const s = setUp({ readers: 5, env: { SEND_RATE_PER_SECOND: '4', WAVE_FIRST_PERCENT: '100' } });
    await s.tick(TUESDAY);
    expect(s.readerMail()).toHaveLength(5);
    expect(s.sleeps).toEqual([250, 250, 250, 250]);
  });
});

describe('automatic pauses', () => {
  it('pauses before wave 2 when hard bounces cross the limit, and only a person resumes', async () => {
    const s = setUp({ readers: 25 });
    await s.tick(TUESDAY);
    s.store.addEvent({ campaignId: s.campaign.id, contactId: s.contacts[0] ?? 0, type: 'hard_bounce', detail: 'Permanent/General' });

    const check = await s.tick(minutes(TUESDAY, 120));
    expect(check.campaigns[0]).toMatchObject({ sent: 0, status: 'paused', note: expect.stringContaining('Hard bounces reached 33.3%') });
    expect(check.stopped).toBe(false);
    expect(s.readerMail()).toHaveLength(3);
    expect(s.store.requireCampaign(s.campaign.id).pausedReason).toContain('Hard bounces reached 33.3%');
    const alert = s.teamMail().at(-1);
    expect(alert?.subject).toBe(`[emailagent] Campaign ${s.campaign.id} paused`);
    expect(alert?.text).toContain('until a person resumes it');

    // Paused campaigns are not touched by later ticks.
    expect((await s.tick(minutes(TUESDAY, 130))).campaigns).toEqual([]);
    expect(() => resumeCampaign({ store: s.store, cfg: s.cfg }, s.campaign.id, '  ', 'cli:me')).toThrow(/note is required/);
    expect(() => resumeCampaign({ store: s.store, cfg: s.cfg }, s.campaign.id, 'auto', 'system')).toThrow(/Only a person/);
    expect(resumeCampaign({ store: s.store, cfg: s.cfg }, s.campaign.id, 'One old address; the rest of the list is clean', 'cli:me')).toBe(true);
    expect(s.store.requireCampaign(s.campaign.id)).toMatchObject({ status: 'sending', pausedReason: null });

    // After the restart, the limits count only what happens next, so wave 2 goes out.
    const resumed = await s.tick(minutes(TUESDAY, 140));
    expect(resumed.campaigns[0]).toMatchObject({ sent: 22, status: 'sent' });
  });

  it('stops all sending when complaints cross the limit', async () => {
    const s = setUp({ readers: 25 });
    await s.tick(TUESDAY);
    s.store.addEvent({ campaignId: s.campaign.id, contactId: s.contacts[1] ?? 0, type: 'complaint' });
    const check = await s.tick(minutes(TUESDAY, 120));
    expect(check.stopped).toBe(true);
    expect(check.campaigns[0]).toMatchObject({ status: 'paused', note: expect.stringContaining('Complaints reached 33.33%') });
    expect(s.store.sendingStopped()).toMatchObject({ stopped: true, reason: expect.stringContaining('Complaints reached') });
    expect(s.teamMail().at(-1)?.text).toContain('All sending is stopped as well');
    expect(await s.tick(minutes(TUESDAY, 130))).toEqual({ stopped: true, campaigns: [] });
    expect(s.readerMail()).toHaveLength(3);
  });

  it('stops all sending when complaints over 30 days cross the limit, and a restart is not undone by old complaints', async () => {
    const s = setUp({ readers: 4, env: { WAVE_FIRST_PERCENT: '100' } });
    // An earlier campaign sent 100; one complaint (1%) arrived that could not be matched to a campaign.
    earlierCampaign(s.store, 100, days(TUESDAY, -7));
    complaintAt(s.store, days(TUESDAY, -6), 'old0@example.net');

    const report = await s.tick(TUESDAY);
    expect(report.stopped).toBe(true);
    expect(report.campaigns[0]).toMatchObject({ sent: 0, status: 'paused', note: expect.stringContaining('over the last 30 days') });
    expect(s.readerMail()).toHaveLength(0);

    s.store.resumeAllSending('Checked: a one-off complaint from an old list', 'cli:me');
    resumeCampaign({ store: s.store, cfg: s.cfg }, s.campaign.id, 'Restarting after the review', 'cli:me');
    const after = await s.tick(minutes(TUESDAY, 10));
    expect(after).toMatchObject({ stopped: false, campaigns: [expect.objectContaining({ sent: 4, status: 'sent' })] });
  });

  it('stops again for a complaint from a new person after a restart, even once the old complaint left the 30-day window', async () => {
    const s = setUp({ readers: 4, env: { WAVE_FIRST_PERCENT: '100' } });
    earlierCampaign(s.store, 100, days(TUESDAY, -10));
    complaintAt(s.store, days(TUESDAY, -25), 'old0@example.net');
    expect((await s.tick(TUESDAY)).stopped).toBe(true);
    s.store.resumeAllSending('Checked: one complaint from an old list', 'cli:me');
    resumeCampaign({ store: s.store, cfg: s.cfg }, s.campaign.id, 'Restarting after the review', 'cli:me');

    // Ten days on, the reviewed complaint is older than 30 days and a new person complained yesterday.
    const later = days(TUESDAY, 10);
    complaintAt(s.store, days(TUESDAY, 9), 'old1@example.net');
    s.store.updateCampaign(s.campaign.id, { sendAt: later.toISOString() });
    const report = await s.tick(later);
    expect(report.stopped).toBe(true);
    expect(report.campaigns[0]).toMatchObject({ sent: 0, status: 'paused', note: expect.stringContaining('over the last 30 days') });
    expect(s.readerMail()).toHaveLength(0);
  });

  it('counts one person once, however many complaint notices arrive for them', async () => {
    const s = setUp({ readers: 4, env: { WAVE_FIRST_PERCENT: '100' } });
    earlierCampaign(s.store, 1000, days(TUESDAY, -10));
    complaintAt(s.store, days(TUESDAY, -5), 'old0@example.net');
    complaintAt(s.store, days(TUESDAY, -5), 'old0@example.net');
    expect(s.store.complaintStats30d(TUESDAY)).toEqual({ sent: 1000, complaints: 1 });
    // 1 in 1000 is the limit itself, so this stops; the repeat notice after the restart does not.
    expect((await s.tick(TUESDAY)).stopped).toBe(true);
    s.store.resumeAllSending('Checked the complaint', 'cli:me');
    resumeCampaign({ store: s.store, cfg: s.cfg }, s.campaign.id, 'Restarting', 'cli:me');
    complaintAt(s.store, minutes(TUESDAY, 5), 'old0@example.net');
    expect(await s.tick(minutes(TUESDAY, 10))).toMatchObject({ stopped: false, campaigns: [expect.objectContaining({ sent: 4, status: 'sent' })] });
  });

  it('stops all sending when a finished campaign crosses a limit late, and only new bounces stop it again', async () => {
    const s = setUp({ readers: 3, env: { WAVE_FIRST_PERCENT: '100' } });
    expect((await s.tick(TUESDAY)).campaigns[0]).toMatchObject({ sent: 3, status: 'sent' });
    s.store.addEvent({ campaignId: s.campaign.id, contactId: s.contacts[0] ?? 0, email: reader(1), type: 'hard_bounce', detail: 'Permanent/General' });

    expect(await s.tick(minutes(TUESDAY, 30))).toEqual({ stopped: true, campaigns: [] });
    expect(s.store.sendingStopped().reason).toBe(
      `Campaign ${s.campaign.id} (sent), after its last email: hard bounces reached 33.3% of emails sent (1 of 3); the limit is 2.0%`,
    );
    const alert = s.teamMail().at(-1);
    expect(alert?.subject).toBe('[emailagent] All sending stopped');
    expect(alert?.text).toContain('hard bounces reached 33.3%');
    expect(alert?.text).not.toContain(reader(1));

    // A person checks the bounce and restarts: the same bounce does not stop sending again.
    s.store.resumeAllSending('One old address; the list is otherwise clean', 'cli:me');
    expect(await s.tick(minutes(TUESDAY, 40))).toEqual({ stopped: false, campaigns: [] });
    s.store.addEvent({ campaignId: s.campaign.id, contactId: s.contacts[1] ?? 0, email: reader(2), type: 'hard_bounce' });
    expect((await s.tick(minutes(TUESDAY, 50))).stopped).toBe(true);
    s.store.resumeAllSending('Second address checked', 'cli:me');
    s.store.addEvent({ campaignId: s.campaign.id, contactId: s.contacts[2] ?? 0, email: reader(3), type: 'complaint' });
    expect((await s.tick(minutes(TUESDAY, 60))).stopped).toBe(true);
    expect(s.store.sendingStopped().reason).toContain('complaints reached 33.33%');
  });

  it('adds a permanent "user unknown" failure to the "do not email" list as a hard bounce', async () => {
    const s = setUp({
      readers: 3,
      env: { WAVE_FIRST_PERCENT: '100' },
      script: (m) => (m.to === reader(2) ? new TransportError('550 5.1.1 <[address]>: user unknown', true, 550) : null),
    });
    const report = await s.tick(TUESDAY);
    expect(report.campaigns[0]).toMatchObject({ sent: 2, failed: 1 });
    expect(s.store.isSuppressed(reader(2))).toBe(true);
    expect(s.store.suppressionCounts().hard_bounce).toBe(1);
    expect(s.store.campaignStats(s.campaign.id)).toMatchObject({ failed: 1, hardBounces: 1 });
    expect(s.store.findLatestSentRecipientByEmail(reader(2))).toBeNull();
    // One bounce in two sends is over the 2% limit, so the campaign pauses itself.
    expect(report.campaigns[0]?.status).toBe('paused');
  });

  it('fails a person at once for other permanent refusals of the recipient or the message, without listing them', async () => {
    const refusals: Record<string, Error> = {
      [reader(2)]: Object.assign(new Error('Recipient command failed: 552 5.2.2 Mailbox full'), { code: 'EENVELOPE', responseCode: 552, command: 'RCPT TO' }),
      [reader(3)]: Object.assign(new Error('Message failed: 554 5.7.1 Message rejected'), { code: 'EMESSAGE', responseCode: 554, command: 'DATA' }),
    };
    const s = setUp({
      readers: 4,
      env: { WAVE_FIRST_PERCENT: '100' },
      script: (m) => {
        const refusal = refusals[m.to];
        return refusal ? toTransportError(refusal) : null;
      },
    });
    const report = await s.tick(TUESDAY);
    expect(report.campaigns[0]).toMatchObject({ sent: 2, failed: 2, status: 'sent' });
    expect(s.transport.failedTo).toEqual([reader(2), reader(3)]); // one attempt each, no retries
    expect(s.store.campaignStats(s.campaign.id)).toMatchObject({ sent: 2, failed: 2, hardBounces: 0, queued: 0 });
    expect(s.store.isSuppressed(reader(2))).toBe(false);
    expect(s.store.isSuppressed(reader(3))).toBe(false);
  });

  it('never emails a person whose data was erased after approval', async () => {
    const s = setUp({ readers: 3, env: { WAVE_FIRST_PERCENT: '100' } });
    expect(s.store.eraseContact(reader(2), 'cli (test)')).toBe(true);
    const report = await s.tick(TUESDAY);
    expect(report.campaigns[0]).toMatchObject({ sent: 2, skipped: 1, status: 'sent' });
    expect(s.readerMail().map((m) => m.to)).toEqual([reader(1), reader(3)]);
    expect(s.transport.sent.map((m) => m.to)).not.toContain('[erased]');
  });

  it('sends nothing more once a person cancels the campaign between waves', async () => {
    const s = setUp();
    const first = await s.tick(TUESDAY);
    expect(first.campaigns[0]).toMatchObject({ sent: 3, status: 'sending' });
    cancelCampaign({ store: s.store }, s.campaign.id, 'cli (test)', 'Wrong audience');
    const later = await s.tick(minutes(TUESDAY, 180));
    expect(later).toEqual({ stopped: false, campaigns: [] });
    expect(s.readerMail()).toHaveLength(3);
    expect(s.store.campaignStats(s.campaign.id)).toMatchObject({ sent: 3, queued: 22 });
  });

  it('retries a temporary failure on later ticks and gives up after 3 attempts', async () => {
    const s = setUp({ readers: 1, script: (m) => (m.to === reader(1) ? new TransportError('421 4.7.0 try again later', false, 421) : null) });
    const first = await s.tick(TUESDAY);
    expect(first.campaigns[0]).toMatchObject({ sent: 0, failed: 0, status: 'sending', note: expect.stringContaining('1 waiting to retry') });
    expect(s.transport.failedTo).toEqual([reader(1)]);
    expect(s.store.queuedRecipients(s.campaign.id, 1, 10)[0]).toMatchObject({ attempts: 1, status: 'queued' });

    await s.tick(minutes(TUESDAY, 1));
    const third = await s.tick(minutes(TUESDAY, 2));
    expect(s.transport.failedTo).toHaveLength(3);
    expect(third.campaigns[0]).toMatchObject({ failed: 1, status: 'sent' });
    expect(s.store.campaignStats(s.campaign.id)).toMatchObject({ failed: 1, queued: 0 });
    expect(s.store.isSuppressed(reader(1))).toBe(false);
  });

  it('pauses when more than 20% of at least 20 attempts fail in one tick', async () => {
    const s = setUp({
      readers: 30,
      env: { WAVE_FIRST_PERCENT: '100' },
      script: (m) => (m.to.endsWith('@example.org') ? new TransportError('Connection closed', false, null) : null),
    });
    const report = await s.tick(TUESDAY);
    expect(s.transport.failedTo).toHaveLength(20);
    expect(report.campaigns[0]).toMatchObject({ status: 'paused', note: expect.stringContaining('20 of 20 send attempts failed') });
    expect(s.teamMail().at(-1)?.subject).toBe(`[emailagent] Campaign ${s.campaign.id} paused`);
  });

  it('pauses at once when the mail server refuses our sign-in, and marks nobody as failed', async () => {
    const signIn = Object.assign(new Error('Invalid login: 535 5.7.8 Authentication credentials invalid'), {
      code: 'EAUTH',
      responseCode: 535,
      command: 'AUTH PLAIN',
    });
    const s = setUp({ readers: 25, env: { WAVE_FIRST_PERCENT: '100' }, script: (m) => (m.to.endsWith('@example.org') ? toTransportError(signIn) : null) });
    const report = await s.tick(TUESDAY);
    expect(report.campaigns[0]).toMatchObject({ sent: 0, failed: 0, status: 'paused', note: expect.stringContaining('SMTP 535') });
    expect(s.transport.failedTo).toHaveLength(1);
    expect(s.store.campaignStats(s.campaign.id)).toMatchObject({ queued: 25, failed: 0, sent: 0 });
    expect(s.store.queuedRecipients(s.campaign.id, 2, 30).every((r) => r.attempts === 0 && r.claimedAt === null)).toBe(true);
    expect(s.store.suppressionCounts().hard_bounce).toBe(0);
    expect(s.teamMail().at(-1)?.text).toContain('Nobody was marked as failed');
  });

  it('pauses instead of sending when the content changed after approval', async () => {
    const s = setUp({ readers: 3 });
    s.store.db.prepare('UPDATE campaigns SET subject = ? WHERE id = ?').run('Something else entirely', s.campaign.id);
    const report = await s.tick(TUESDAY);
    expect(report.campaigns[0]).toMatchObject({ sent: 0, status: 'paused', note: expect.stringContaining('no longer matches') });
    expect(s.readerMail()).toHaveLength(0);
  });
});

describe('controls', () => {
  it('sends nothing while all sending is stopped', async () => {
    const s = setUp({ readers: 3 });
    s.store.stopAllSending('Checking DNS', 'cli:me');
    expect(await s.tick(TUESDAY)).toEqual({ stopped: true, campaigns: [] });
    expect(s.transport.sent).toHaveLength(0);
  });

  it('lets only one worker send at a time', async () => {
    const s = setUp({ readers: 3 });
    s.store.setMeta('send_lease', minutes(TUESDAY, 1).toISOString());
    expect(await s.tick(TUESDAY)).toEqual({ stopped: false, campaigns: [] });
    expect(s.transport.sent).toHaveLength(0);

    // An expired lease is taken over, and released at the end of the tick.
    s.store.setMeta('send_lease', minutes(TUESDAY, -1).toISOString());
    const report = await s.tick(TUESDAY);
    expect(report.campaigns[0]?.sent).toBe(1);
    expect(s.store.getMeta('send_lease')).toBeNull();
  });

  it('pauses and resumes a campaign on a person\'s request', async () => {
    const s = setUp({ readers: 3 });
    const deps = { store: s.store, cfg: s.cfg, transport: s.transport };
    expect(await pauseCampaign(deps, s.campaign.id, 'Checking the list', 'cli:me')).toBe(true);
    expect(s.store.requireCampaign(s.campaign.id)).toMatchObject({ status: 'paused', pausedReason: 'Checking the list' });
    expect(s.store.auditLog()[0]).toMatchObject({ action: 'campaign.pause', actor: 'cli:me', detail: { reason: 'Checking the list' } });
    expect(s.teamMail()).toHaveLength(1);
    expect(await pauseCampaign(deps, s.campaign.id, 'again', 'cli:me')).toBe(false);

    expect(await s.tick(TUESDAY)).toEqual({ stopped: false, campaigns: [] });
    expect(resumeCampaign(deps, s.campaign.id, 'List checked', 'cli:me')).toBe(true);
    expect(s.store.requireCampaign(s.campaign.id).status).toBe('approved');
    expect(s.store.auditLog()[0]).toMatchObject({ action: 'campaign.resume', detail: { note: 'List checked', status: 'approved' } });
    expect(resumeCampaign(deps, s.campaign.id, 'twice', 'cli:me')).toBe(false);
    expect((await s.tick(TUESDAY)).campaigns[0]?.sent).toBe(1);
  });
});
