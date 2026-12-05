import { beforeAll, describe, expect, it } from 'vitest';
import { approveCampaign } from '../src/approval.js';
import { MemoryTransport } from '../src/send/transport.js';
import { runSendTick } from '../src/send/worker.js';
import type { NewCampaign } from '../src/types.js';
import { listUpdates } from '../src/updates/list.js';
import { memoryStore, testConfig } from './helpers/config.js';

beforeAll(() => {
  process.env.OUTREACH_SILENT = '1';
});

const MONDAY = new Date('2026-12-07T04:30:00.000Z');
const TUESDAY = new Date('2026-12-08T05:30:00.000Z');

const campaign: NewCampaign = {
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
};

describe('campaign.wave_done', () => {
  it('is audited once per wave when today has nobody left in it, and shows in the timeline', async () => {
    const store = memoryStore();
    const cfg = testConfig();
    for (let i = 1; i <= 20; i += 1) {
      const { id } = store.upsertContact({ email: `reader${i}@example.org`, segment: 'fashion', lastActivityAt: new Date(Date.UTC(2026, 11, 1) - i * 60_000).toISOString() });
      store.setConsent(id, { status: 'granted', method: 'form', consentedAt: '2026-11-01T04:30:00Z', proof: 'form' });
    }
    const { id } = store.createCampaign(campaign);
    approveCampaign({ store, cfg, now: MONDAY }, id, 'approver@example.com');
    const transport = new MemoryTransport();
    const tick = (at: Date) => runSendTick({ store, cfg, transport, now: () => at, sleep: async () => {} });

    await tick(TUESDAY);
    await tick(new Date(TUESDAY.getTime() + 60_000));
    await tick(new Date(TUESDAY.getTime() + 125 * 60_000));

    const waves = store.auditLog({ campaignId: id }).filter((e) => e.action === 'campaign.wave_done').reverse();
    expect(waves.map((e) => e.detail)).toEqual([
      { wave: 1, sent: 2, day: '2026-12-08' },
      { wave: 2, sent: 18, day: '2026-12-08' },
    ]);
    const titles = listUpdates(store, 1, { emailId: id }).items.map((u) => u.title);
    expect(titles).toContain('Wave 1 sent to 2 people');
    expect(titles).toContain('Wave 2 sent to 18 people');
    expect(titles).toContain('Finished: sent to 20 people');
  });

  it('records wave 2 for each day the daily cap ends, not only the last day', async () => {
    const store = memoryStore();
    const cfg = testConfig({ WARMUP_DAILY_CAPS: '10,10,10,10' });
    for (let i = 1; i <= 15; i += 1) {
      const { id } = store.upsertContact({ email: `reader${i}@example.org`, segment: 'fashion', lastActivityAt: new Date(Date.UTC(2026, 11, 1) - i * 60_000).toISOString() });
      store.setConsent(id, { status: 'granted', method: 'form', consentedAt: '2026-11-01T04:30:00Z', proof: 'form' });
    }
    const { id } = store.createCampaign(campaign);
    approveCampaign({ store, cfg, now: MONDAY }, id, 'approver@example.com');
    const transport = new MemoryTransport();
    const tick = (at: Date) => runSendTick({ store, cfg, transport, now: () => at, sleep: async () => {} });
    await tick(TUESDAY);
    await tick(new Date(TUESDAY.getTime() + 125 * 60_000));
    await tick(new Date(TUESDAY.getTime() + 130 * 60_000));
    const waves = store.auditLog({ campaignId: id }).filter((e) => e.action === 'campaign.wave_done').reverse();
    expect(waves.map((e) => e.detail)).toContainEqual({ wave: 2, sent: 9, day: '2026-12-08' });
  });
});
