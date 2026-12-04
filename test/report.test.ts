import { beforeAll, describe, expect, it } from 'vitest';
import type { Store } from '../src/db/store.js';
import { cancelCampaign } from '../src/pipeline/run.js';
import { buildWeeklyReport, sendWeeklyReport } from '../src/report.js';
import { MemoryTransport } from '../src/send/transport.js';
import type { Campaign, NewCampaign } from '../src/types.js';
import { memoryStore, testConfig } from './helpers/config.js';

beforeAll(() => {
  process.env.OUTREACH_SILENT = '1';
});

const cfg = testConfig();
const DAY = 86_400_000;

function newCampaign(overrides: Partial<NewCampaign> = {}): NewCampaign {
  return {
    runId: null,
    featureId: 'fabric-library',
    segment: 'fashion',
    status: 'sending',
    subject: 'Find any fabric in seconds',
    preheader: 'Search by colour',
    paragraphs: ['One.', 'Two.', 'Three.'],
    linkText: 'Open the fabric library',
    linkUrl: 'https://www.example.com/fabrics',
    image: null,
    facts: [],
    claimMap: [],
    qa: { verdict: 'pass', checks: [], ai: null, checkedAt: '' },
    writer: 'offline-template',
    ...overrides,
  };
}

/** A campaign with `sent` delivered emails (contact ids from `firstContact`), marked sent at `sentAt`. */
function sentCampaign(store: Store, opts: { sent: number; firstContact: number; sentAt: Date | null; overrides?: Partial<NewCampaign> }): Campaign {
  const campaign = store.createCampaign(newCampaign(opts.overrides));
  const ids = Array.from({ length: opts.sent }, (_, i) => opts.firstContact + i);
  store.insertRecipients(campaign.id, ids.map((contactId) => ({ contactId, email: `r${contactId}@example.org`, firstName: null, consentAt: null, wave: 1 as const })));
  for (const id of ids) store.markSent(campaign.id, id, `m${id}@mail.example.com`, '2026-12-08');
  if (opts.sentAt) {
    // The emails went out when the campaign finished, not when this test ran.
    store.db.prepare('UPDATE recipients SET sent_at = ? WHERE campaign_id = ?').run(opts.sentAt.toISOString(), campaign.id);
    store.transition(campaign.id, ['sending'], 'sent', { sentAt: opts.sentAt.toISOString() });
  }
  return store.requireCampaign(campaign.id);
}

function events(store: Store, campaignId: number, type: 'hard_bounce' | 'complaint' | 'unsubscribe' | 'click', contactIds: number[]): void {
  for (const contactId of contactIds) store.addEvent({ campaignId, contactId, type });
}

describe('buildWeeklyReport', () => {
  it('reports last week\'s emails with their rates and limits, straight from the store', () => {
    const store = memoryStore();
    const now = new Date();

    // Last week's email: 200 sent, 1 failed, 2 skipped.
    const main = sentCampaign(store, { sent: 200, firstContact: 1, sentAt: new Date(now.getTime() - DAY), overrides: {} });
    store.insertRecipients(main.id, [301, 302, 303].map((contactId) => ({ contactId, email: `r${contactId}@example.org`, firstName: null, consentAt: null, wave: 2 as const })));
    store.markFailed(main.id, 301, '550 user unknown', { permanent: true, maxAttempts: 3 });
    store.markSkipped(main.id, 302, 'unsubscribed');
    store.markSkipped(main.id, 303, 'unsubscribed');
    events(store, main.id, 'hard_bounce', [1, 2, 3]);
    events(store, main.id, 'unsubscribe', [4, 5, 6]);
    events(store, main.id, 'click', [10, 10, 11, 12, 13, 14, 15, 16, 17]);

    // An older email is left out; one waiting for approval is listed.
    sentCampaign(store, { sent: 10, firstContact: 1000, sentAt: new Date(now.getTime() - 10 * DAY), overrides: { featureId: 'old-feature' } });
    const waiting = store.createCampaign(newCampaign({ status: 'draft', featureId: 'costume-tracker', segment: 'film_ott', subject: 'Track <every> costume & fitting' }));
    store.transition(waiting.id, ['draft'], 'pending_approval', { approvalRequestedAt: now.toISOString(), expiresAt: new Date(now.getTime() + 2 * DAY).toISOString() });

    // Audience and the "do not email" list.
    const add = (email: string, segment: string, consent: 'granted' | 'none'): void => {
      const { id } = store.upsertContact({ email, segment });
      store.setConsent(id, consent === 'granted' ? { status: 'granted', method: 'form', consentedAt: '2026-11-01T00:00:00Z', proof: 'x' } : { status: 'none' });
    };
    add('a@example.com', 'fashion', 'granted');
    add('b@example.com', 'fashion', 'granted');
    add('c@example.com', 'fashion', 'granted');
    add('d@example.com', 'fashion', 'none');
    add('e@example.com', 'film_ott', 'granted');
    store.suppress({ email: 'c@example.com' }, 'unsubscribed', null, 'one_click');
    store.suppress({ email: 'gone1@example.net' }, 'hard_bounce');
    store.suppress({ email: 'gone2@example.net' }, 'hard_bounce');
    store.suppress({ email: 'angry@example.net' }, 'complaint');

    // AI spend this week: US$0.75 at ₹93.
    const call = { runId: null, campaignId: null, step: 'write', model: 'claude-opus-5-5', inputTokens: 1000, outputTokens: 500, cacheReadTokens: 0, cacheWriteTokens: 0, ok: true, error: null };
    store.addLlmCall({ ...call, costUsd: 0.5 });
    store.addLlmCall({ ...call, costUsd: 0.25 });

    const report = buildWeeklyReport(store, cfg, now);
    expect(report.subject).toMatch(/^\[emailagent\] Outreach report, .+ to .+: REVIEW$/);
    const text = report.text;
    for (const line of [
      'Status: REVIEW. Unsubscribes went over 1%',
      'Sending: running.',
      `#${main.id} fabric-library to Fashion designers and labels (sent `,
      '  Sent 200, failed 1, skipped 2',
      '  Hard bounces 3 (1.5%, watch)',
      '  Complaints 0 (0.00%, target)',
      '  Unsubscribes 3 (1.5%, review)',
      '  Clicks 9, unique 8 (4.0% of sent)',
      `#${waiting.id} costume-tracker to Costume teams in film and OTT: "Track <every> costume & fitting", expires `,
      'Fashion designers and labels: 2 of 4 contacts (1 without consent, 1 withdrawn)',
      'Costume teams in film and OTT: 1 of 1 contacts',
      'DO-NOT-EMAIL LIST: 4 in total',
      'unsubscribed 1, hard bounce 2, complaint 1, added by hand 0, "remove me" reply 0, data erased 0',
      'AI COST THIS WEEK: ₹69.75 (US$0.75 at ₹93 per US$, 2 calls)',
    ]) {
      expect(text).toContain(line);
    }
    expect(text).not.toContain('old-feature');
    expect(report.html).toContain('Track &lt;every&gt; costume &amp; fitting');
    expect(report.html).not.toContain('<every>');
    expect(report.html).toContain('1.5%, review');
  });

  it('marks the stop limits and a stopped switch', () => {
    const store = memoryStore();
    const now = new Date();
    const bounced = sentCampaign(store, { sent: 100, firstContact: 1, sentAt: new Date(now.getTime() - DAY) });
    events(store, bounced.id, 'hard_bounce', [1, 2]);
    events(store, bounced.id, 'unsubscribe', [3]);
    const complained = sentCampaign(store, { sent: 1000, firstContact: 200, sentAt: null, overrides: { segment: 'film_ott' } });
    events(store, complained.id, 'complaint', [200]);
    store.transition(complained.id, ['sending'], 'paused', { pausedReason: 'Complaints reached 0.10% of emails sent' });
    store.stopAllSending('Complaints reached 0.10% of emails sent', 'system');

    const { text } = buildWeeklyReport(store, cfg, now);
    expect(text).toContain('Status: STOP. All sending is stopped.');
    expect(text).toContain('Sending: STOPPED since ');
    expect(text).toContain('  Hard bounces 2 (2.0%, stop)');
    expect(text).toContain('  Unsubscribes 1 (1.0%, watch)');
    expect(text).toContain(`#${complained.id} fabric-library to Costume teams in film and OTT (PAUSED: Complaints reached 0.10% of emails sent)`);
    expect(text).toContain('  Complaints 1 (0.10%, stop)');
    expect(text).toContain(`Campaign #${complained.id} is paused`);
  });

  it('keeps a campaign cancelled after it sent, with its complaint, in the numbers', () => {
    const store = memoryStore();
    const campaign = sentCampaign(store, { sent: 4, firstContact: 1, sentAt: null });
    store.insertRecipients(campaign.id, Array.from({ length: 36 }, (_, i) => ({ contactId: 100 + i, email: `q${i}@example.org`, firstName: null, consentAt: null, wave: 2 as const })));
    events(store, campaign.id, 'complaint', [1]);
    store.transition(campaign.id, ['sending'], 'paused', { pausedReason: 'Complaints reached 25.00% of emails sent' });
    cancelCampaign({ store }, campaign.id, 'cli (asha)', 'Wrong list');
    expect(store.requireCampaign(campaign.id).status).toBe('cancelled');

    // An older cancelled campaign whose emails went out before the week stays out.
    const old = sentCampaign(store, { sent: 2, firstContact: 500, sentAt: null, overrides: { featureId: 'old-feature' } });
    store.db.prepare('UPDATE recipients SET sent_at = ? WHERE campaign_id = ?').run(new Date(Date.now() - 9 * DAY).toISOString(), old.id);
    cancelCampaign({ store }, old.id, 'cli (asha)', 'Old');

    const { text, subject, html } = buildWeeklyReport(store, cfg, new Date(Date.now() + 1000));
    expect(subject).toMatch(/: STOP$/);
    expect(text).not.toContain('Nothing was sent this week.');
    expect(text).not.toContain('No emails went out in the last 7 days.');
    expect(text).toContain(`#${campaign.id} fabric-library to Fashion designers and labels (CANCELLED: Wrong list)`);
    expect(text).toContain('  Sent 4, failed 0, skipped 0, never sent 36');
    expect(text).toContain('  Complaints 1 (25.00%, stop)');
    expect(text).toContain(`Campaign #${campaign.id} was cancelled after 4 emails went out: Wrong list`);
    expect(text).not.toContain('old-feature');
    expect(html).toContain('<td style="padding:4px 8px;border-bottom:1px solid #eee;vertical-align:top;">cancelled</td>');
  });

  it('says so when nothing went out', () => {
    const { text, subject } = buildWeeklyReport(memoryStore(), cfg, new Date());
    expect(subject).toMatch(/: OK$/);
    expect(text).toContain('No emails went out in the last 7 days.');
    expect(text).toContain('Nothing is waiting.');
    expect(text).toContain('AI COST THIS WEEK: ₹0.00');
  });
});

describe('sendWeeklyReport', () => {
  it('emails the report to the report readers', async () => {
    const store = memoryStore();
    const transport = new MemoryTransport();
    const now = new Date();
    const report = await sendWeeklyReport({ store, cfg: testConfig({ REPORT_EMAILS: 'sir@example.com,ops@example.com' }), transport, now });
    expect(transport.sent.map((m) => m.to)).toEqual(['sir@example.com', 'ops@example.com']);
    expect(transport.sent[0]).toMatchObject({ subject: report.subject, text: report.text, html: report.html, replyTo: null });
    expect(store.auditLog()[0]).toMatchObject({ action: 'report.weekly', detail: { delivered: 2, total: 2 } });
  });
});
