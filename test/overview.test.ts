/**
 * Home: the "This week" stepper for each status, the next action, numbers from sending, events
 * and inbox tables, and the health rates against the pause limits.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { Overview, ThisWeekStep } from '../src/api/contract.js';
import type { AuthUser } from '../src/auth/types.js';
import { loadConfig } from '../src/config.js';
import { saveFeature } from '../src/db/features-repo.js';
import { campaignNumbers, recentNumbers } from '../src/home/numbers.js';
import { buildOverview } from '../src/home/overview.js';
import { rateView } from '../src/home/health.js';
import { createRuntime, type Runtime } from '../src/runtime.js';
import { MemoryTransport } from '../src/send/transport.js';
import type { CampaignStatus, NewCampaign } from '../src/types.js';
import { buildServer, serverDepsFromRuntime } from '../src/web/server.js';
import { addUser, signedIn } from './helpers/app.js';
import { memoryStore, testEnv } from './helpers/config.js';

beforeAll(() => {
  process.env.OUTREACH_SILENT = '1';
});

const NOW = new Date('2026-12-07T04:30:00.000Z');
const OWNER: AuthUser = { id: 1, name: 'Anil', email: 'owner@example.com', role: 'owner' };
const VIEWER: AuthUser = { id: 2, name: 'Vera', email: 'viewer@example.com', role: 'viewer' };

function runtime(now: Date = NOW): Runtime {
  return createRuntime({ cfg: loadConfig(testEnv()), store: memoryStore(), transport: new MemoryTransport(), llm: null, now: () => now });
}

function campaign(status: CampaignStatus, overrides: Partial<NewCampaign> = {}): NewCampaign {
  return {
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
    qa: status === 'blocked'
      ? { verdict: 'block', checks: [{ level: 'block', code: 'claim', message: 'A claim has no source' }], ai: null, checkedAt: NOW.toISOString() }
      : { verdict: 'pass', checks: [], ai: null, checkedAt: NOW.toISOString() },
    writer: 'offline-template',
    ...overrides,
  };
}

const states = (steps: ThisWeekStep[]): string => steps.map((s) => s.state[0]).join('');

describe('this week', () => {
  const cases: Array<[CampaignStatus, string, string]> = [
    // d = done, c = current, p = problem, u = upcoming
    ['draft', 'ddcuuu', 'approve'],
    ['pending_approval', 'ddcuuu', 'approve'],
    ['blocked', 'dpuuuu', 'fix_draft'],
    ['approved', 'dddcuu', 'none'],
    ['sending', 'ddddcu', 'none'],
    ['paused', 'ddddpu', 'resume'],
    ['sent', 'dddddd', 'none'],
    ['rejected', 'ddpuuu', 'add_features'],
  ];
  for (const [status, expected, action] of cases) {
    it(`shows ${status} on the stepper and picks the next action`, () => {
      const rt = runtime();
      rt.store.setMeta('setup_completed_at', NOW.toISOString());
      const c = rt.store.createCampaign(campaign(status));
      if (status === 'paused') rt.store.updateCampaign(c.id, { pausedReason: 'Bounces reached 2%' });
      const o = buildOverview(rt, OWNER);
      expect(o.thisWeek.emailId).toBe(c.id);
      expect(states(o.thisWeek.steps)).toBe(expected);
      expect(o.thisWeek.nextAction.kind).toBe(action);
      if (status === 'paused') expect(o.thisWeek.steps[4]?.detail).toBe('Paused: Bounces reached 2%');
      if (status === 'blocked') expect(o.thisWeek.steps[1]?.detail).toContain('A claim has no source');
    });
  }

  it('names a finished approval step "Approved" with who approved it, and an open one "Waiting for your OK"', () => {
    const rt = runtime();
    rt.store.setMeta('setup_completed_at', NOW.toISOString());
    const c = rt.store.createCampaign(campaign('approved'));
    rt.store.updateCampaign(c.id, { approvedAt: NOW.toISOString(), approvedBy: 'app (Anil Sharma)' });
    const step = buildOverview(rt, OWNER).thisWeek.steps[2];
    expect(step).toMatchObject({ id: 'waiting_for_ok', label: 'Approved', state: 'done', detail: 'By Anil Sharma' });

    const rt2 = runtime();
    rt2.store.setMeta('setup_completed_at', NOW.toISOString());
    rt2.store.createCampaign(campaign('pending_approval'));
    expect(buildOverview(rt2, OWNER).thisWeek.steps[2]).toMatchObject({ label: 'Waiting for your OK', state: 'current' });
  });

  it('says when the next draft runs when there is no email this week', () => {
    const rt = runtime(new Date('2026-12-07T05:00:00.000Z'));
    rt.store.setMeta('setup_completed_at', NOW.toISOString());
    const o = buildOverview(rt, OWNER);
    expect(o.thisWeek.emailId).toBeNull();
    expect(o.thisWeek.steps.every((s) => s.state === 'upcoming')).toBe(true);
    // Monday 10:00 IST has just passed, so the next draft is the following Monday.
    expect(o.thisWeek.nextDraftAt).toBe('2026-12-14T04:30:00.000Z');
    expect(o.thisWeek.headline).toBe('Your first weekly email will be drafted on Monday 14 Dec at 10:00.');
    expect(o.numbers.thisEmail).toBeNull();
  });

  it('offers Draft now once a live feature has a usable picture and someone can be emailed', () => {
    const rt = runtime(new Date('2026-12-07T05:00:00.000Z'));
    rt.store.setMeta('setup_completed_at', NOW.toISOString());
    expect(buildOverview(rt, OWNER).thisWeek.nextAction).toMatchObject({ kind: 'add_features', label: 'Add your features' });
    const feature = { id: 'fabric-library', name: 'Fabric library', url: 'https://www.example.com/fabrics', status: 'live' as const, audience: ['fashion'], priority: 1, angleHint: null, images: [], source: 'app' as const };
    saveFeature(rt.store, feature, 'app (Anil)');
    // Live, but the weekly draft cannot use it without a picture we may use.
    expect(buildOverview(rt, OWNER).thisWeek.nextAction).toMatchObject({ kind: 'add_features', label: 'Add a picture to a feature' });
    const picture = { id: 'a', url: 'https://www.example.com/a.png', alt: 'Fabric shelves', owner: 'Our team', license: 'owned' as const, showsPeople: false, peopleRelease: false, aiMade: false, bytes: null, confirmed: true };
    saveFeature(rt.store, { ...feature, images: [picture] }, 'app (Anil)');
    expect(buildOverview(rt, OWNER).thisWeek.nextAction.kind).toBe('add_contacts');
    const { id } = rt.store.upsertContact({ email: 'priya@example.com', segment: 'fashion', name: 'Priya Shah', lastActivityAt: null });
    rt.store.setConsent(id, { status: 'granted', method: 'form', consentedAt: '2026-11-01T04:30:00Z', proof: 'form' });
    expect(buildOverview(rt, OWNER).thisWeek.nextAction).toEqual({ kind: 'draft_now', label: 'Draft now', href: '/emails' });
    expect(buildOverview(rt, VIEWER).thisWeek.nextAction).toEqual({ kind: 'none', label: 'See all emails', href: '/emails' });
  });

  it('asks the owner to finish setting up first, and viewers only to look', () => {
    const rt = runtime();
    rt.store.createCampaign(campaign('pending_approval'));
    expect(buildOverview(rt, OWNER).thisWeek.nextAction.kind).toBe('finish_setup');
    const forViewer = buildOverview(rt, VIEWER).thisWeek.nextAction;
    expect(forViewer).toMatchObject({ kind: 'approve', label: 'See the draft' });
  });

  it('points to the inbox when replies wait for an answer', () => {
    const rt = runtime();
    rt.store.setMeta('setup_completed_at', NOW.toISOString());
    const c = rt.store.createCampaign(campaign('sent'));
    rt.store.updateCampaign(c.id, { sentAt: NOW.toISOString() });
    addThread(rt, c.id, 'interested', true);
    const o = buildOverview(rt, OWNER);
    expect(o.inboxNeedsReply).toBe(1);
    expect(o.thisWeek.nextAction).toMatchObject({ kind: 'reply_inbox', href: '/inbox' });
  });
});

function addThread(rt: Runtime, campaignId: number, label: string, needsReply: boolean, contactId: number | null = null): number {
  const at = new Date().toISOString();
  const t = rt.store.db
    .prepare(
      `INSERT INTO mail_threads (contact_id, contact_email, campaign_id, subject, label, summary, needs_reply, last_message_at, created_at, updated_at)
       VALUES (?, ?, ?, 'Re: Fabric', ?, 'Wants to know more', ?, ?, ?, ?)`,
    )
    .run(contactId, `c${Math.random()}@example.com`, campaignId, label, needsReply ? 1 : 0, at, at, at);
  rt.store.db
    .prepare(
      `INSERT INTO mail_messages (thread_id, direction, kind, from_email, subject, text_body, sent_at, created_at)
       VALUES (?, 'in', ?, 'someone@example.com', 'Re: Fabric', 'Sounds good', ?, ?)`,
    )
    .run(t.lastInsertRowid, label === 'out_of_office' ? 'auto' : 'reply', at, at);
  return Number(t.lastInsertRowid);
}

describe('numbers', () => {
  it('counts sent, delivered, unique clicks, replies, interested, unsubscribes, bounces and complaints', () => {
    const rt = runtime(new Date());
    const c = rt.store.createCampaign(campaign('sending'));
    const ids: number[] = [];
    for (let i = 1; i <= 4; i++) {
      const { id } = rt.store.upsertContact({ email: `p${i}@example.com`, segment: 'fashion', name: `P ${i}`, lastActivityAt: null });
      ids.push(id);
    }
    rt.store.insertRecipients(c.id, ids.map((id, i) => ({ contactId: id, email: `p${i + 1}@example.com`, firstName: null, consentAt: null, wave: 1 })));
    for (const id of ids.slice(0, 3)) rt.store.markSent(c.id, id, `<m${id}@example.com>`, '2026-12-05');
    const [a, b, d] = ids as [number, number, number];
    rt.store.addEvent({ campaignId: c.id, contactId: a, type: 'delivery' });
    rt.store.addEvent({ campaignId: c.id, contactId: b, type: 'delivery' });
    rt.store.addEvent({ campaignId: c.id, contactId: a, type: 'click' });
    rt.store.addEvent({ campaignId: c.id, contactId: a, type: 'click' });
    rt.store.addEvent({ campaignId: c.id, contactId: b, type: 'unsubscribe' });
    rt.store.addEvent({ campaignId: c.id, contactId: d, type: 'hard_bounce' });
    rt.store.addEvent({ campaignId: c.id, contactId: d, type: 'complaint' });
    addThread(rt, c.id, 'interested', true, a);
    addThread(rt, c.id, 'wants_call', true, b);
    addThread(rt, c.id, 'question', true);
    addThread(rt, c.id, 'out_of_office', false);

    const n = campaignNumbers(rt.store, c.id);
    expect(n).toEqual({ recipients: 4, sent: 3, delivered: 2, clicks: 1, replies: 3, interested: 2, unsubscribes: 1, bounces: 1, complaints: 1 });
    const month = recentNumbers(rt.store, new Date(), 30);
    expect(month).toMatchObject({ sent: 3, clicks: 1, replies: 3, interested: 2 });
    const tomorrow = recentNumbers(rt.store, new Date(Date.now() + 40 * 86_400_000), 30);
    expect(tomorrow.sent).toBe(0);
  });
});

describe('health', () => {
  it('rates against the pause limits: ok, near from half the limit, over at the limit', () => {
    expect(rateView(0, 0, 0.02)).toEqual({ value: 0, limit: 0.02, state: 'ok' });
    expect(rateView(1, 200, 0.02).state).toBe('ok');
    expect(rateView(1, 100, 0.02).state).toBe('near');
    expect(rateView(2, 100, 0.02).state).toBe('over');
  });

  it('shows the warm-up step, the cap, the inbox and Claude status in the overview API', async () => {
    const rt = runtime();
    const app = buildServer(serverDepsFromRuntime(rt));
    await addUser(rt, 'owner@example.com', 'owner');
    const owner = await signedIn(app, 'owner@example.com');
    const res = await owner.get('/api/overview');
    expect(res.statusCode).toBe(200);
    const o = res.json() as Overview;
    expect(o.health.warmup).toMatchObject({ day: 1 });
    expect(o.health.dailyCap).toBe(o.health.warmup?.cap);
    expect(o.health.sentToday).toBe(0);
    expect(o.health.claude).toBe('off');
    expect(o.health.sending.stopped).toBe(false);
    expect(o.demo).toBe(false);
    expect((await app.inject({ method: 'GET', url: '/api/overview' })).statusCode).toBe(401);
  });
});
