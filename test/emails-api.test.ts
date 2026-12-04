/**
 * The weekly emails in the app: list, detail, approval bound to the content fingerprint (a changed
 * email is refused with 409), roles, reject, pause and resume with notes, and the test send.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { EmailDetail, EmailsPage, RecipientsPage } from '../src/api/contract.js';
import { loadConfig } from '../src/config.js';
import type { Store } from '../src/db/store.js';
import { createRuntime, type Runtime } from '../src/runtime.js';
import { MemoryTransport } from '../src/send/transport.js';
import type { NewCampaign } from '../src/types.js';
import { buildServer, serverDepsFromRuntime } from '../src/web/server.js';
import { addUser, signedIn } from './helpers/app.js';
import { memoryStore, testEnv } from './helpers/config.js';

beforeAll(() => {
  process.env.OUTREACH_SILENT = '1';
});

// Monday 7 Dec 2026, 10:00 IST; the next send slot is Tuesday 11:00 IST.
const NOW = new Date('2026-12-07T04:30:00.000Z');

function campaign(overrides: Partial<NewCampaign> = {}): NewCampaign {
  return {
    runId: null,
    featureId: 'fabric-library',
    segment: 'fashion',
    status: 'pending_approval',
    subject: 'Find any fabric in seconds',
    preheader: 'Search by colour, weave and weight',
    paragraphs: ['One.', 'Two.', 'Three.'],
    linkText: 'Open the fabric library',
    linkUrl: 'https://www.example.com/fabrics',
    image: null,
    facts: [{ id: 'f1', fact: 'Search 4,000 fabrics', quote: 'Search over 4,000 fabrics by colour' }],
    claimMap: [{ sentence: 'One.', factIds: ['f1'] }],
    qa: { verdict: 'pass', checks: [], ai: null, checkedAt: '2026-12-07T04:00:00.000Z' },
    writer: 'offline-template',
    ...overrides,
  };
}

function addPeople(store: Store, n: number): void {
  for (let i = 1; i <= n; i++) {
    const { id } = store.upsertContact({ email: `person${i}@example.com`, segment: 'fashion', name: `Person ${i}`, lastActivityAt: null });
    store.setConsent(id, { status: 'granted', method: 'form', consentedAt: '2026-11-01T04:30:00Z', proof: 'form' });
  }
}

async function setup(): Promise<{ rt: Runtime; transport: MemoryTransport; app: ReturnType<typeof buildServer>; id: number }> {
  const cfg = loadConfig(testEnv());
  const transport = new MemoryTransport();
  const rt = createRuntime({ cfg, store: memoryStore(), transport, llm: null, now: () => NOW });
  const app = buildServer(serverDepsFromRuntime(rt));
  addPeople(rt.store, 5);
  const created = rt.store.createCampaign(campaign());
  rt.store.updateCampaign(created.id, { expiresAt: '2026-12-08T04:30:00.000Z', approvalRequestedAt: NOW.toISOString() });
  await addUser(rt, 'owner@example.com', 'owner', 'Anil Kumar');
  await addUser(rt, 'viewer@example.com', 'viewer', 'Vera');
  return { rt, transport, app, id: created.id };
}

describe('emails API', () => {
  it('lists emails with their plain stage and numbers, and filters by stage', async () => {
    const { app, id } = await setup();
    const owner = await signedIn(app, 'owner@example.com');
    const list = (await owner.get('/api/emails')).json() as EmailsPage;
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).toMatchObject({ id, stage: 'waiting_for_ok', segmentLabel: 'Fashion designers and labels' });
    expect(list.items[0]?.numbers.sent).toBe(0);
    const sent = (await owner.get('/api/emails?stage=sent')).json() as EmailsPage;
    expect(sent.items).toHaveLength(0);
    expect((await owner.get('/api/emails?stage=nonsense')).statusCode).toBe(400);
  });

  it('shows the detail with the fingerprint, facts and what each role may do', async () => {
    const { app, id } = await setup();
    const owner = await signedIn(app, 'owner@example.com');
    const detail = (await owner.get(`/api/emails/${id}`)).json() as EmailDetail;
    expect(detail.fingerprint).toMatch(/^[0-9a-f]{16}$/);
    expect(detail.facts[0]?.quote).toContain('4,000 fabrics');
    expect(detail.previewText).toContain('Hi Priya,');
    expect(detail.can).toMatchObject({ approve: true, reject: true, pause: false, resume: false });
    const viewer = await signedIn(app, 'viewer@example.com');
    const seen = (await viewer.get(`/api/emails/${id}`)).json() as EmailDetail;
    expect(seen.can.approve).toBe(false);
    expect((await owner.get('/api/emails/999')).statusCode).toBe(404);
  });

  it('a viewer cannot approve', async () => {
    const { app, id } = await setup();
    const viewer = await signedIn(app, 'viewer@example.com');
    const detail = (await viewer.get(`/api/emails/${id}`)).json() as EmailDetail;
    const res = await viewer.post(`/api/emails/${id}/approve`, { fingerprint: detail.fingerprint });
    expect(res.statusCode).toBe(403);
  });

  it('approves exactly the version shown, and refuses a changed email with 409', async () => {
    const { app, rt, id } = await setup();
    const owner = await signedIn(app, 'owner@example.com');
    const shown = (await owner.get(`/api/emails/${id}`)).json() as EmailDetail;

    // Someone edits the email after the approver opened it.
    const current = rt.store.requireCampaign(id);
    rt.store.updateContent(id, {
      content: { ...current, subject: 'A different subject' },
      qa: current.qa,
      writer: 'person',
      status: 'draft',
    });
    const stale = await owner.post(`/api/emails/${id}/approve`, { fingerprint: shown.fingerprint });
    expect(stale.statusCode).toBe(409);
    expect((stale.json() as { error: { message: string } }).error.message).toMatch(/changed after you opened it/);
    expect(rt.store.requireCampaign(id).status).toBe('draft');

    const fresh = (await owner.get(`/api/emails/${id}`)).json() as EmailDetail;
    expect(fresh.fingerprint).not.toBe(shown.fingerprint);
    const ok = await owner.post(`/api/emails/${id}/approve`, { fingerprint: fresh.fingerprint, note: 'Looks good' });
    expect(ok.statusCode).toBe(200);
    const approved = ok.json() as EmailDetail;
    expect(approved.email.stage).toBe('scheduled');
    expect(approved.approval.approvedBy).toBe('app (Anil Kumar)');
    expect(approved.approval.decisionNote).toBe('Looks good');
    expect(approved.recipientCounts.queued).toBe(5);
    expect(approved.timeline.some((u) => u.title.startsWith('Approved by Anil Kumar'))).toBe(true);
    // A second approval is refused: it is no longer waiting.
    expect((await owner.post(`/api/emails/${id}/approve`, { fingerprint: fresh.fingerprint })).statusCode).toBe(409);
  });

  it('refuses a malformed fingerprint and needs a note to reject', async () => {
    const { app, rt, id } = await setup();
    const owner = await signedIn(app, 'owner@example.com');
    expect((await owner.post(`/api/emails/${id}/approve`, { fingerprint: 'abc' })).statusCode).toBe(400);
    expect((await owner.post(`/api/emails/${id}/reject`, { note: '  ' })).statusCode).toBe(400);
    const res = await owner.post(`/api/emails/${id}/reject`, { note: 'Pick another feature' });
    expect(res.statusCode).toBe(200);
    expect((res.json() as EmailDetail).email.stage).toBe('rejected');
    expect(rt.store.requireCampaign(id).decisionNote).toBe('Pick another feature');
  });

  it('pauses with a reason and resumes only with a note', async () => {
    const { app, id } = await setup();
    const owner = await signedIn(app, 'owner@example.com');
    const detail = (await owner.get(`/api/emails/${id}`)).json() as EmailDetail;
    await owner.post(`/api/emails/${id}/approve`, { fingerprint: detail.fingerprint });
    expect((await owner.post(`/api/emails/${id}/pause`, {})).statusCode).toBe(400);
    const paused = await owner.post(`/api/emails/${id}/pause`, { reason: 'Checking the list' });
    expect((paused.json() as EmailDetail).email.stage).toBe('paused');
    expect((paused.json() as EmailDetail).can.resume).toBe(true);
    expect((await owner.post(`/api/emails/${id}/resume`, { note: '' })).statusCode).toBe(400);
    const resumed = await owner.post(`/api/emails/${id}/resume`, { note: 'List checked' });
    expect(resumed.statusCode).toBe(200);
    expect((resumed.json() as EmailDetail).email.stage).toBe('scheduled');
    expect((await owner.post(`/api/emails/${id}/resume`, { note: 'again' })).statusCode).toBe(409);
  });

  it('lists recipients with their state after approval', async () => {
    const { app, id } = await setup();
    const owner = await signedIn(app, 'owner@example.com');
    const detail = (await owner.get(`/api/emails/${id}`)).json() as EmailDetail;
    await owner.post(`/api/emails/${id}/approve`, { fingerprint: detail.fingerprint });
    const page = (await owner.get(`/api/emails/${id}/recipients?limit=2`)).json() as RecipientsPage;
    expect(page.items).toHaveLength(2);
    expect(page.items[0]?.state).toBe('queued');
    expect(page.nextCursor).toBe('2');
    const none = (await owner.get(`/api/emails/${id}/recipients?state=clicked`)).json() as RecipientsPage;
    expect(none.items).toHaveLength(0);
  });

  it('sends a test only to the signed-in person, marked [Test]', async () => {
    const { app, transport, id } = await setup();
    const owner = await signedIn(app, 'owner@example.com');
    const res = await owner.post(`/api/emails/${id}/test-send`, {});
    expect(res.statusCode).toBe(200);
    expect(transport.sent).toHaveLength(1);
    expect(transport.sent[0]?.to).toBe('owner@example.com');
    expect(transport.sent[0]?.subject).toMatch(/^\[Test\] /);
    const viewer = await signedIn(app, 'viewer@example.com');
    expect((await viewer.post(`/api/emails/${id}/test-send`, {})).statusCode).toBe(403);
  });

  it('serves the preview for a sandboxed frame with its own strict policy', async () => {
    const { app, id } = await setup();
    const owner = await signedIn(app, 'owner@example.com');
    const res = await owner.get(`/api/emails/${id}/preview?size=phone`);
    expect(res.statusCode).toBe(200);
    expect(String(res.headers['content-type'])).toMatch(/^text\/html/);
    expect(String(res.headers['content-security-policy'])).toMatch(/^sandbox; default-src 'none'/);
    expect(res.headers['x-frame-options']).toBe('SAMEORIGIN');
    expect(res.body).toContain('Find any fabric in seconds');
    const anonymous = await app.inject({ method: 'GET', url: `/api/emails/${id}/preview` });
    expect(anonymous.statusCode).toBe(401);
  });

  it('stops all sending for approvers and switches it back on only for the owner with a note', async () => {
    const { app, rt } = await setup();
    await addUser(rt, 'approver@example.com', 'approver', 'Asha');
    const approver = await signedIn(app, 'approver@example.com');
    expect((await approver.post('/api/sending/stop', { reason: '' })).statusCode).toBe(400);
    const stopped = await approver.post('/api/sending/stop', { reason: 'Checking the list' });
    expect(stopped.json()).toMatchObject({ stopped: true, reason: 'Checking the list', by: 'Asha' });
    expect((await approver.post('/api/sending/resume', { note: 'ok' })).statusCode).toBe(403);
    const owner = await signedIn(app, 'owner@example.com');
    expect((await owner.post('/api/sending/resume', { note: '' })).statusCode).toBe(400);
    const back = await owner.post('/api/sending/resume', { note: 'List checked' });
    expect(back.json()).toMatchObject({ stopped: false });
    expect(rt.store.sendingStopped().stopped).toBe(false);
  });
});
