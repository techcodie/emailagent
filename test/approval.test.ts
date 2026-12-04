import { beforeAll, describe, expect, it } from 'vitest';
import {
  ApprovalError,
  approvalSummary,
  approvalUrl,
  approveCampaign,
  expireStaleApprovals,
  fingerprintOf,
  firstWaveSize,
  rejectCampaign,
  requestApproval,
  verifyApprovalToken,
} from '../src/approval.js';
import type { Config } from '../src/config.js';
import type { Store } from '../src/db/store.js';
import { MemoryTransport } from '../src/send/transport.js';
import type { Campaign, NewCampaign } from '../src/types.js';
import { formatLocal } from '../src/util/time.js';
import { memoryStore, testConfig } from './helpers/config.js';

beforeAll(() => {
  process.env.OUTREACH_SILENT = '1';
});

// Monday 7 Dec 2026, 10:00 IST. The next send slot is Tuesday 8 Dec, 11:00 IST.
const MONDAY = new Date('2026-12-07T04:30:00.000Z');
const TUESDAY_SLOT = '2026-12-08T05:30:00.000Z';
const hoursLater = (h: number): Date => new Date(MONDAY.getTime() + h * 3_600_000);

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
    qa: {
      verdict: 'pass',
      checks: [{ level: 'warn', code: 'long_subject', message: 'The subject is close to 55 characters' }],
      ai: { verdict: 'pass', issues: ['Paragraph 3 could be shorter'], model: 'claude-opus-5-5' },
      checkedAt: '2026-12-07T04:00:00.000Z',
    },
    writer: 'offline-template',
    ...overrides,
  };
}

function addContact(
  store: Store,
  email: string,
  opts: { segment?: string; name?: string; consent?: 'granted' | 'none'; activity?: string | null } = {},
): number {
  const { id } = store.upsertContact({ email, segment: opts.segment ?? 'fashion', name: opts.name ?? null, lastActivityAt: opts.activity ?? null });
  if ((opts.consent ?? 'granted') === 'granted') {
    store.setConsent(id, { status: 'granted', method: 'form', consentedAt: '2026-11-01T04:30:00Z', proof: 'form' });
  } else {
    store.setConsent(id, { status: 'none' });
  }
  return id;
}

function addPeople(store: Store, n: number): void {
  for (let i = 1; i <= n; i += 1) {
    addContact(store, `person${i}@example.com`, { name: `Person${String.fromCharCode(64 + ((i % 26) || 26))} Test`, activity: new Date(Date.UTC(2026, 10, i)).toISOString() });
  }
}

function setUp(cfgOverrides: Record<string, string> = {}): { store: Store; cfg: Config; transport: MemoryTransport; campaign: Campaign } {
  const store = memoryStore();
  const cfg = testConfig(cfgOverrides);
  const transport = new MemoryTransport();
  const campaign = store.createCampaign(newCampaign());
  return { store, cfg, transport, campaign };
}

function tokenFrom(text: string): string {
  const match = /https:\/\/agent\.example\.com\/approve\/([A-Za-z0-9_.-]+)/.exec(text);
  if (!match?.[1]) throw new Error('no approval link found');
  return match[1];
}

describe('requestApproval', () => {
  it('moves the draft to pending and emails each approver their own link with the full preview', async () => {
    const { store, cfg, transport, campaign } = setUp({ APPROVER_EMAILS: 'approver@example.com,backup@example.com' });
    addPeople(store, 25);
    const result = await requestApproval({ store, cfg, transport, now: MONDAY }, campaign.id, 'cli:me');

    expect(result).toEqual({ sentTo: ['approver@example.com', 'backup@example.com'], expiresAt: hoursLater(72).toISOString(), recipients: 25 });
    expect(store.requireCampaign(campaign.id)).toMatchObject({
      status: 'pending_approval',
      approvalRequestedAt: MONDAY.toISOString(),
      expiresAt: hoursLater(72).toISOString(),
    });
    expect(transport.sent.map((m) => m.to)).toEqual(['approver@example.com', 'backup@example.com']);
    const [first, second] = transport.sent;
    expect(first?.subject).toBe('[Approve?] Find any fabric in seconds');
    const text = first?.text ?? '';
    for (const part of [
      'Feature: fabric-library',
      'Audience: Fashion designers and labels',
      'Would go to: 25 people',
      `Sending would start: ${formatLocal(new Date(TUESDAY_SLOT), 'Asia/Kolkata')}`,
      'wave 1 goes to the 3 most recently active (10%)',
      'Wave 2, the other 22, follows 120 minutes later',
      'At most 200 emails go out on that sending day',
      'QA verdict: pass',
      '- The subject is close to 55 characters (long_subject)',
      '- AI review: Paragraph 3 could be shorter',
      `The link works until ${formatLocal(hoursLater(72), 'Asia/Kolkata')}.`,
      'Subject: Find any fabric in seconds',
      'Hi Priya,',
      'Open the fabric library: https://www.example.com/fabrics?utm_source=feature-email',
      'Unsubscribe with one click: https://agent.example.com/u/preview',
    ]) {
      expect(text).toContain(part);
    }
    // Each approver has a different link, bound to them.
    const a = verifyApprovalToken({ store, cfg }, tokenFrom(text), MONDAY);
    const b = verifyApprovalToken({ store, cfg }, tokenFrom(second?.text ?? ''), MONDAY);
    expect(a).toMatchObject({ ok: true, approver: 'approver@example.com' });
    expect(b).toMatchObject({ ok: true, approver: 'backup@example.com' });
    expect(tokenFrom(text)).not.toBe(tokenFrom(second?.text ?? ''));
    expect(first?.html).toContain('Review and approve');
    expect(store.auditLog()[0]).toMatchObject({ action: 'campaign.request_approval', actor: 'cli:me', campaignId: campaign.id });
  });

  it('keeps the original expiry when asked again', async () => {
    const { store, cfg, transport, campaign } = setUp();
    await requestApproval({ store, cfg, transport, now: MONDAY }, campaign.id, 'cli:me');
    const again = await requestApproval({ store, cfg, transport, now: hoursLater(5) }, campaign.id, 'cli:me');
    expect(again.expiresAt).toBe(hoursLater(72).toISOString());
    expect(store.requireCampaign(campaign.id).expiresAt).toBe(hoursLater(72).toISOString());
    expect(transport.sent).toHaveLength(2);
  });

  it('refuses campaigns that did not pass QA or are not waiting', async () => {
    const { store, cfg, transport } = setUp();
    const blocked = store.createCampaign(newCampaign({ status: 'blocked', qa: { verdict: 'block', checks: [], ai: null, checkedAt: '' } }));
    const fixDraft = store.createCampaign(newCampaign({ qa: { verdict: 'fix', checks: [], ai: null, checkedAt: '' } }));
    const approved = store.createCampaign(newCampaign({ status: 'approved' }));
    const code = async (id: number): Promise<unknown> =>
      requestApproval({ store, cfg, transport, now: MONDAY }, id, 'cli:me').then(
        () => 'no error',
        (e: unknown) => (e instanceof ApprovalError ? e.code : e),
      );
    expect(await code(blocked.id)).toBe('qa_not_passed');
    expect(await code(fixDraft.id)).toBe('qa_not_passed');
    expect(await code(approved.id)).toBe('not_pending');
    expect(await code(999)).toBe('not_found');
    expect(transport.sent).toHaveLength(0);
  });
});

describe('approval links', () => {
  it('rejects tampered tokens and approvers who are no longer on the list', async () => {
    const { store, cfg, transport, campaign } = setUp();
    await requestApproval({ store, cfg, transport, now: MONDAY }, campaign.id, 'cli:me');
    const token = tokenFrom(transport.sent[0]?.text ?? '');
    const [data, sig] = token.split('.') as [string, string];
    const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(data, 'base64url').toString()), m: 2 })).toString('base64url');
    expect(verifyApprovalToken({ store, cfg }, `${forged}.${sig}`, MONDAY)).toEqual({ ok: false, reason: 'invalid' });
    expect(verifyApprovalToken({ store, cfg }, `${data}.${sig}x`, MONDAY)).toEqual({ ok: false, reason: 'invalid' });
    expect(verifyApprovalToken({ store, cfg }, 'garbage', MONDAY)).toEqual({ ok: false, reason: 'invalid' });
    const otherApprovers = testConfig({ APPROVER_EMAILS: 'someone-else@example.com' });
    expect(verifyApprovalToken({ store, cfg: otherApprovers }, token, MONDAY)).toEqual({ ok: false, reason: 'invalid' });
  });

  it('stops working when the content changes', async () => {
    const { store, cfg, transport, campaign } = setUp();
    await requestApproval({ store, cfg, transport, now: MONDAY }, campaign.id, 'cli:me');
    const token = tokenFrom(transport.sent[0]?.text ?? '');
    store.updateContent(campaign.id, { content: { ...campaign, subject: 'A different subject' }, qa: campaign.qa, writer: 'person', status: 'draft' });
    // Content changed and the request was cleared.
    expect(verifyApprovalToken({ store, cfg }, token, MONDAY)).toEqual({ ok: false, reason: 'changed' });
    // Even after a fresh request, the old link stays dead; the new one works.
    await requestApproval({ store, cfg, transport, now: MONDAY }, campaign.id, 'cli:me');
    expect(verifyApprovalToken({ store, cfg }, token, MONDAY)).toEqual({ ok: false, reason: 'changed' });
    expect(verifyApprovalToken({ store, cfg }, tokenFrom(transport.sent[1]?.text ?? ''), MONDAY)).toMatchObject({ ok: true });
    // Approving with the hash the old page showed fails too.
    expect(() => approveCampaign({ store, cfg, now: MONDAY }, campaign.id, 'approver@example.com', { expectedHash: campaign.contentHash })).toThrow(
      expect.objectContaining({ code: 'changed' }),
    );
  });

  it('expires with the campaign', async () => {
    const { store, cfg, transport, campaign } = setUp();
    await requestApproval({ store, cfg, transport, now: MONDAY }, campaign.id, 'cli:me');
    const token = tokenFrom(transport.sent[0]?.text ?? '');
    expect(verifyApprovalToken({ store, cfg }, token, hoursLater(71.9))).toMatchObject({ ok: true });
    expect(verifyApprovalToken({ store, cfg }, token, hoursLater(72))).toEqual({ ok: false, reason: 'expired' });
    expect(approvalUrl(cfg, store.requireCampaign(campaign.id), 'approver@example.com', MONDAY)).toBe(`https://agent.example.com/approve/${token}`);
  });

  it('reports a campaign that is no longer waiting', async () => {
    const { store, cfg, transport, campaign } = setUp();
    addPeople(store, 3);
    await requestApproval({ store, cfg, transport, now: MONDAY }, campaign.id, 'cli:me');
    const token = tokenFrom(transport.sent[0]?.text ?? '');
    approveCampaign({ store, cfg, now: MONDAY }, campaign.id, 'approver@example.com');
    expect(verifyApprovalToken({ store, cfg }, token, MONDAY)).toEqual({ ok: false, reason: 'not_pending' });
  });
});

describe('approveCampaign', () => {
  it('locks only consenting, unsuppressed contacts of the segment and schedules the next slot', async () => {
    const { store, cfg, transport, campaign } = setUp();
    const priya = addContact(store, 'priya@example.com', { name: 'Priya Shah', activity: '2026-12-01T00:00:00Z' });
    const rahul = addContact(store, 'rahul@example.com', { name: 'RAHUL KUMAR', activity: '2026-11-01T00:00:00Z' });
    addContact(store, 'trackb@example.com', { consent: 'none' });
    addContact(store, 'gone@example.com');
    store.suppress({ email: 'gone@example.com' }, 'unsubscribed', null, 'one_click');
    addContact(store, 'film@example.com', { segment: 'film_ott' });
    await requestApproval({ store, cfg, transport, now: MONDAY }, campaign.id, 'cli:me');

    const result = approveCampaign({ store, cfg, now: hoursLater(2) }, campaign.id, 'approver@example.com', { expectedHash: campaign.contentHash, note: 'Looks good' });
    expect(result).toEqual({ sendAt: TUESDAY_SLOT, recipients: 2, wave1: 1 });
    expect(store.requireCampaign(campaign.id)).toMatchObject({
      status: 'approved',
      approvedAt: hoursLater(2).toISOString(),
      approvedBy: 'approver@example.com',
      sendAt: TUESDAY_SLOT,
      decisionNote: 'Looks good',
    });
    const locked = store.queuedRecipients(campaign.id, 2, 100);
    expect(locked.map((r) => [r.contactId, r.wave, r.firstName])).toEqual([
      [priya, 1, 'Priya'],
      [rahul, 2, 'Rahul'],
    ]);
    const audit = store.auditLog().find((a) => a.action === 'campaign.approve');
    expect(audit).toMatchObject({ actor: 'approver@example.com', campaignId: campaign.id });
    expect(audit?.detail).toEqual({ contentHash: campaign.contentHash, recipients: 2, waves: [1, 1], sendAt: TUESDAY_SLOT, note: 'Looks good' });
  });

  it('puts 10% (rounded up) in the first wave', () => {
    const { store, cfg, campaign } = setUp();
    addPeople(store, 25);
    expect(approveCampaign({ store, cfg, now: MONDAY }, campaign.id, 'approver@example.com')).toMatchObject({ recipients: 25, wave1: 3 });
    expect(store.countQueued(campaign.id, 1)).toBe(3);
    expect(store.countQueued(campaign.id, 2)).toBe(22);
    expect(firstWaveSize(1, 10)).toBe(1);
    expect(firstWaveSize(10, 10)).toBe(1);
    expect(firstWaveSize(11, 10)).toBe(2);
    expect(firstWaveSize(5, 100)).toBe(5);
  });

  it('cannot approve twice', () => {
    const { store, cfg, campaign } = setUp();
    addPeople(store, 4);
    approveCampaign({ store, cfg, now: MONDAY }, campaign.id, 'approver@example.com');
    expect(() => approveCampaign({ store, cfg, now: MONDAY }, campaign.id, 'approver@example.com')).toThrow(expect.objectContaining({ code: 'not_pending' }));
    expect(store.campaignStats(campaign.id).total).toBe(4);
  });

  it('changes nothing when nobody can be emailed', async () => {
    const { store, cfg, transport, campaign } = setUp();
    addContact(store, 'trackb@example.com', { consent: 'none' });
    await requestApproval({ store, cfg, transport, now: MONDAY }, campaign.id, 'cli:me');
    expect(transport.sent[0]?.text).toContain('Would go to: 0 people');
    expect(() => approveCampaign({ store, cfg, now: MONDAY }, campaign.id, 'approver@example.com')).toThrow(expect.objectContaining({ code: 'no_recipients' }));
    expect(store.requireCampaign(campaign.id).status).toBe('pending_approval');
    expect(store.campaignStats(campaign.id).total).toBe(0);
  });

  it('expires a request that is too old instead of approving it', async () => {
    const { store, cfg, transport, campaign } = setUp();
    addPeople(store, 3);
    await requestApproval({ store, cfg, transport, now: MONDAY }, campaign.id, 'cli:me');
    expect(() => approveCampaign({ store, cfg, now: hoursLater(73) }, campaign.id, 'approver@example.com')).toThrow(expect.objectContaining({ code: 'expired' }));
    expect(store.requireCampaign(campaign.id).status).toBe('expired');
    expect(store.campaignStats(campaign.id).total).toBe(0);
  });

  it('expires a draft checked more than APPROVAL_TTL_HOURS ago instead of approving it', () => {
    // The draft was checked on Monday at 09:30 IST; 72 hours later it can no longer be approved.
    const { store, cfg, campaign } = setUp();
    addPeople(store, 3);
    const late = (): unknown => approveCampaign({ store, cfg, now: hoursLater(72) }, campaign.id, 'approver@example.com');
    expect(late).toThrow(expect.objectContaining({ code: 'expired', message: expect.stringContaining('last checked more than 72 hours ago') }));
    expect(store.requireCampaign(campaign.id).status).toBe('expired');
    expect(store.campaignStats(campaign.id).total).toBe(0);
    expect(store.auditLog()[0]).toMatchObject({ action: 'campaign.expire', detail: { from: 'draft' } });

    // Just inside the window it is approvable.
    const fresh = store.createCampaign(newCampaign());
    expect(approveCampaign({ store, cfg, now: hoursLater(71) }, fresh.id, 'approver@example.com')).toMatchObject({ recipients: 3 });
  });

  it('will not ask for approval of a draft checked too long ago', async () => {
    const { store, cfg, transport, campaign } = setUp();
    await expect(requestApproval({ store, cfg, transport, now: hoursLater(73) }, campaign.id, 'cli:me')).rejects.toMatchObject({ code: 'expired' });
    expect(transport.sent).toEqual([]);
    expect(store.requireCampaign(campaign.id).status).toBe('expired');
  });

  it('approves only the text whose fingerprint the approver gives', () => {
    const { store, cfg, campaign } = setUp();
    addPeople(store, 3);
    const fingerprint = fingerprintOf(campaign);
    expect(fingerprint).toMatch(/^[0-9a-f]{16}$/);
    expect(() => approveCampaign({ store, cfg, now: MONDAY }, campaign.id, 'approver@example.com', { expectedHash: 'f'.repeat(16) })).toThrow(expect.objectContaining({ code: 'changed' }));
    expect(() => approveCampaign({ store, cfg, now: MONDAY }, campaign.id, 'approver@example.com', { expectedHash: fingerprint.slice(0, 8) })).toThrow(expect.objectContaining({ code: 'changed' }));
    expect(approveCampaign({ store, cfg, now: MONDAY }, campaign.id, 'approver@example.com', { expectedHash: fingerprint.toUpperCase() })).toMatchObject({ recipients: 3 });
  });

  it('sums up what an approver signs off: audience, timing, waves, QA, the email and its fingerprint', () => {
    const { store, cfg, campaign } = setUp({ WARMUP_DAILY_CAPS: '10' });
    addPeople(store, 25);
    const text = approvalSummary({ store, cfg, now: MONDAY }, campaign);
    for (const line of [
      `Campaign #${campaign.id} (draft)`,
      'Would go to: 25 people right now',
      `Sending would start: ${formatLocal(new Date(TUESDAY_SLOT), 'Asia/Kolkata')}`,
      'wave 1 goes to the 1 most recently active (10%) at the send slot.',
      'At most 10 emails go out on that sending day; the other 15 continue at the next send slots',
      'QA verdict: pass',
      '- The subject is close to 55 characters (long_subject)',
      'Subject: Find any fabric in seconds',
      'Preview line: Search by colour, weave and weight',
      `Fingerprint: ${fingerprintOf(campaign)}`,
    ]) {
      expect(text).toContain(line);
    }
    expect(text).toContain('One.');
    expect(store.requireCampaign(campaign.id).status).toBe('draft'); // showing changes nothing
  });

  it('refuses content that was changed behind the store\'s back', () => {
    const { store, cfg, campaign } = setUp();
    addPeople(store, 3);
    store.db.prepare('UPDATE campaigns SET subject = ? WHERE id = ?').run('Edited directly', campaign.id);
    expect(() => approveCampaign({ store, cfg, now: MONDAY }, campaign.id, 'approver@example.com')).toThrow(expect.objectContaining({ code: 'changed' }));
  });

  it('refuses drafts that did not pass QA', () => {
    const { store, cfg } = setUp();
    addPeople(store, 3);
    const fix = store.createCampaign(newCampaign({ qa: { verdict: 'fix', checks: [], ai: null, checkedAt: '' } }));
    expect(() => approveCampaign({ store, cfg, now: MONDAY }, fix.id, 'approver@example.com')).toThrow(expect.objectContaining({ code: 'qa_not_passed' }));
  });
});

describe('reject and expire', () => {
  it('rejects with a note', async () => {
    const { store, cfg, transport, campaign } = setUp();
    await requestApproval({ store, cfg, transport, now: MONDAY }, campaign.id, 'cli:me');
    rejectCampaign({ store, cfg, now: MONDAY }, campaign.id, 'approver@example.com', 'Wrong feature this week');
    expect(store.requireCampaign(campaign.id)).toMatchObject({ status: 'rejected', decisionNote: 'Wrong feature this week' });
    expect(store.auditLog()[0]).toMatchObject({ action: 'campaign.reject', detail: { note: 'Wrong feature this week' } });
    expect(() => rejectCampaign({ store, cfg }, campaign.id, 'approver@example.com', 'again')).toThrow(expect.objectContaining({ code: 'not_pending' }));
    expect(() => rejectCampaign({ store, cfg }, 999, 'approver@example.com', 'x')).toThrow(expect.objectContaining({ code: 'not_found' }));
  });

  it('expires stale requests only', async () => {
    const { store, cfg, transport, campaign } = setUp();
    const later = store.createCampaign(newCampaign());
    await requestApproval({ store, cfg, transport, now: MONDAY }, campaign.id, 'cli:me');
    await requestApproval({ store, cfg, transport, now: hoursLater(24) }, later.id, 'cli:me');
    expect(expireStaleApprovals({ store, cfg, now: hoursLater(80) })).toBe(1);
    expect(store.requireCampaign(campaign.id).status).toBe('expired');
    expect(store.requireCampaign(later.id).status).toBe('pending_approval');
    expect(store.auditLog()[0]).toMatchObject({ action: 'campaign.expire', campaignId: campaign.id });
    expect(expireStaleApprovals({ store, cfg, now: hoursLater(80) })).toBe(0);
  });

  it('also expires drafts nobody asked approval for once their check is too old', () => {
    const { store, cfg, campaign } = setUp();
    const recent = store.createCampaign(newCampaign({ qa: { ...newCampaign().qa, checkedAt: '2026-12-09T04:00:00.000Z' } }));
    expect(expireStaleApprovals({ store, cfg, now: hoursLater(71) })).toBe(0);
    expect(expireStaleApprovals({ store, cfg, now: hoursLater(73) })).toBe(1);
    expect(store.requireCampaign(campaign.id).status).toBe('expired');
    expect(store.requireCampaign(recent.id).status).toBe('draft');
  });
});
